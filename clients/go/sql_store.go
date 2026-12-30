package dshapp

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"unicode/utf8"
)

const defaultSQLCheckpointTable = "dsh_checkpoints"

var sqlIdentSegmentPattern = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]{0,62}$`)

// SQLDialect selects the parameter placeholder syntax used by SQLCheckpointStore.
type SQLDialect string

const (
	// SQLDialectPostgres uses $1, $2, ... placeholders (default).
	SQLDialectPostgres SQLDialect = "postgres"
	// SQLDialectSQLite uses ?, ?, ... placeholders.
	SQLDialectSQLite SQLDialect = "sqlite"
)

type sqlStoreConfig struct {
	table   string
	dialect SQLDialect
	tenant  string
}

// SQLStoreOption configures SQLCheckpointStore.
type SQLStoreOption func(*sqlStoreConfig)

// WithSQLTable sets the table name (or schema.table) used by SQLCheckpointStore.
func WithSQLTable(table string) SQLStoreOption {
	return func(c *sqlStoreConfig) {
		c.table = table
	}
}

// WithSQLDialect sets the SQL placeholder dialect (postgres or sqlite).
func WithSQLDialect(dialect SQLDialect) SQLStoreOption {
	return func(c *sqlStoreConfig) {
		c.dialect = dialect
	}
}

// WithSQLTenant pins the SQLCheckpointStore to a single tenant ID.
func WithSQLTenant(tenant string) SQLStoreOption {
	return func(c *sqlStoreConfig) {
		c.tenant = tenant
	}
}

func validSQLTableIdent(table string) bool {
	if table == "" {
		return false
	}
	parts := strings.Split(table, ".")
	if len(parts) > 2 {
		return false
	}
	for _, p := range parts {
		if !sqlIdentSegmentPattern.MatchString(p) {
			return false
		}
	}
	return true
}

// SQLCheckpointSchema returns the DDL statement creating the checkpoint table
// for table (defaults to "dsh_checkpoints" when empty). Returns "" if table is invalid.
func SQLCheckpointSchema(table string) string {
	if table == "" {
		table = defaultSQLCheckpointTable
	}
	if !validSQLTableIdent(table) {
		return ""
	}
	return fmt.Sprintf(
		"CREATE TABLE IF NOT EXISTS %s (\n\tid TEXT PRIMARY KEY,\n\tvalue TEXT NOT NULL,\n\trevision BIGINT NOT NULL\n);",
		table,
	)
}

// SQLCheckpointStore implements CheckpointStore (and TenantScopedCheckpointStore)
// on top of Go's standard library database/sql using optimistic CAS with revisions.
type SQLCheckpointStore struct {
	db      *sql.DB
	table   string
	dialect SQLDialect
	tenant  string
}

// NewSQLCheckpointStore validates db and options and constructs a SQLCheckpointStore.
func NewSQLCheckpointStore(db *sql.DB, opts ...SQLStoreOption) (*SQLCheckpointStore, error) {
	if db == nil {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "sql db required"}
	}
	cfg := sqlStoreConfig{
		table:   defaultSQLCheckpointTable,
		dialect: SQLDialectPostgres,
	}
	for _, opt := range opts {
		if opt != nil {
			opt(&cfg)
		}
	}
	if !validSQLTableIdent(cfg.table) {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "invalid sql table name"}
	}
	switch cfg.dialect {
	case SQLDialectPostgres, SQLDialectSQLite:
	default:
		return nil, &AppError{Code: ErrInvalidInput, Detail: "unsupported sql dialect"}
	}
	if cfg.tenant != "" && !validDurableID(cfg.tenant) {
		return nil, &AppError{Code: ErrInvalidInput, Detail: "invalid sql tenant"}
	}
	return &SQLCheckpointStore{
		db:      db,
		table:   cfg.table,
		dialect: cfg.dialect,
		tenant:  cfg.tenant,
	}, nil
}

// Tenant returns the bound tenant ID, or "" if multi-tenant.
func (s *SQLCheckpointStore) Tenant() string {
	if s == nil {
		return ""
	}
	return s.tenant
}

func (s *SQLCheckpointStore) ph(index int) string {
	if s.dialect == SQLDialectSQLite {
		return "?"
	}
	return fmt.Sprintf("$%d", index)
}

// Read returns the stored JSON record for key, if present.
func (s *SQLCheckpointStore) Read(ctx context.Context, key string) (string, bool, error) {
	if s == nil || s.db == nil {
		return "", false, &AppError{Code: ErrNotConfigured, Detail: "nil sql checkpoint store"}
	}
	if err := checkContextAborted(ctx); err != nil {
		return "", false, err
	}
	if !validText(key) || len(key) > 512 {
		return "", false, &AppError{Code: ErrInvalidInput, Detail: "invalid checkpoint key"}
	}
	query := fmt.Sprintf("SELECT value FROM %s WHERE id = %s", s.table, s.ph(1))
	var val string
	err := s.db.QueryRowContext(ctx, query, key).Scan(&val)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return "", false, nil
		}
		if ctx.Err() != nil {
			return "", false, &AppError{Code: ErrAborted}
		}
		return "", false, &AppError{Code: ErrRuntimeFailed, Detail: "checkpoint store read failed"}
	}
	return val, true, nil
}

// CompareAndSwap atomically updates key if its current value equals expected
// (nil expected inserts only if the key does not exist) using revision-checked CAS.
func (s *SQLCheckpointStore) CompareAndSwap(ctx context.Context, key string, expected *string, next string) (bool, error) {
	if s == nil || s.db == nil {
		return false, &AppError{Code: ErrNotConfigured, Detail: "nil sql checkpoint store"}
	}
	if err := checkContextAborted(ctx); err != nil {
		return false, err
	}
	if !validText(key) || len(key) > 512 {
		return false, &AppError{Code: ErrInvalidInput, Detail: "invalid checkpoint key"}
	}
	if !utf8.ValidString(next) || len(next) > maxDurableRecordBytes {
		return false, &AppError{Code: ErrInvalidInput, Detail: "invalid checkpoint value"}
	}

	if expected == nil {
		query := fmt.Sprintf(
			"INSERT INTO %s (id, value, revision) VALUES (%s, %s, 1) ON CONFLICT (id) DO NOTHING",
			s.table, s.ph(1), s.ph(2),
		)
		res, err := s.db.ExecContext(ctx, query, key, next)
		if err != nil {
			if ctx.Err() != nil {
				return false, &AppError{Code: ErrAborted}
			}
			return false, &AppError{Code: ErrRuntimeFailed, Detail: "checkpoint store write failed"}
		}
		rows, err := res.RowsAffected()
		if err != nil {
			return false, &AppError{Code: ErrRuntimeFailed, Detail: "checkpoint store write failed"}
		}
		return rows == 1, nil
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		if ctx.Err() != nil {
			return false, &AppError{Code: ErrAborted}
		}
		return false, &AppError{Code: ErrRuntimeFailed, Detail: "checkpoint store tx failed"}
	}
	defer func() { _ = tx.Rollback() }()

	selectQuery := fmt.Sprintf("SELECT value, revision FROM %s WHERE id = %s", s.table, s.ph(1))
	var curVal string
	var curRev int64
	if err := tx.QueryRowContext(ctx, selectQuery, key).Scan(&curVal, &curRev); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		if ctx.Err() != nil {
			return false, &AppError{Code: ErrAborted}
		}
		return false, &AppError{Code: ErrRuntimeFailed, Detail: "checkpoint store read failed"}
	}
	if curVal != *expected {
		return false, nil
	}

	updateQuery := fmt.Sprintf(
		"UPDATE %s SET value = %s, revision = %s WHERE id = %s AND revision = %s",
		s.table, s.ph(1), s.ph(2), s.ph(3), s.ph(4),
	)
	res, err := tx.ExecContext(ctx, updateQuery, next, curRev+1, key, curRev)
	if err != nil {
		if ctx.Err() != nil {
			return false, &AppError{Code: ErrAborted}
		}
		return false, &AppError{Code: ErrRuntimeFailed, Detail: "checkpoint store write failed"}
	}
	rows, err := res.RowsAffected()
	if err != nil {
		return false, &AppError{Code: ErrRuntimeFailed, Detail: "checkpoint store write failed"}
	}
	if rows != 1 {
		return false, nil
	}
	if err := tx.Commit(); err != nil {
		if ctx.Err() != nil {
			return false, &AppError{Code: ErrAborted}
		}
		return false, &AppError{Code: ErrRuntimeFailed, Detail: "checkpoint store commit failed"}
	}
	return true, nil
}
