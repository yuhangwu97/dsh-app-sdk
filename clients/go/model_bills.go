package dshapp

import (
	"bytes"
	"context"
	"encoding/json"
	"regexp"
	"strings"
	"unicode/utf8"
)

// ModelBillItem is a verified provider bill. Billed is in millionths of CNY.
// Supply the original provider request ID when one was recorded.
type ModelBillItem struct {
	Ref               ModelCostRef `json:"ref"`
	BillID            string       `json:"billId"`
	Billed            int64        `json:"billed"`
	ProviderRequestID *string      `json:"providerRequestId,omitempty"`
}

// ModelBillLine reports the outcome of one imported bill.
// Delta equals billed minus estimated when the estimate is known.
type ModelBillLine struct {
	Ref               ModelCostRef `json:"ref"`
	BillID            string       `json:"billId"`
	Billed            int64        `json:"billed"`
	ProviderRequestID *string      `json:"providerRequestId"`
	Estimated         *int64       `json:"estimated"`
	Delta             *int64       `json:"delta"`
	Status            string       `json:"status"`
	Reason            *string      `json:"reason"`
	Note              *string      `json:"note"`
	ReviewedBy        *string      `json:"reviewedBy,omitempty"`
}

// ModelBillBatch is a snapshot in import order. Billed sums matched and
// accepted lines, including bills already reconciled before this request.
// In two-person settlement, ImportedBy identifies the maker. StatementSHA256
// binds every line to the original supplier export. PendingReview counts
// matching estimates that still need an independent decision.
type ModelBillBatch struct {
	Period          string          `json:"period"`
	App             string          `json:"app"`
	BatchID         string          `json:"batchId"`
	ImportedBy      string          `json:"importedBy,omitempty"`
	StatementSHA256 string          `json:"statementSha256,omitempty"`
	Supplier        string          `json:"supplier,omitempty"`
	Account         string          `json:"account,omitempty"`
	Currency        string          `json:"currency,omitempty"`
	PendingReview   int64           `json:"pendingReview,omitempty"`
	Matched         int64           `json:"matched"`
	Differences     int64           `json:"differences"`
	Conflicts       int64           `json:"conflicts"`
	Accepted        int64           `json:"accepted"`
	Rejected        int64           `json:"rejected"`
	Billed          int64           `json:"billed"`
	Items           []ModelBillLine `json:"items"`
}

// MarshalJSON retains explicit zero counts and null reviewers in a two-person
// batch while keeping legacy snapshots free of review fields.
func (b ModelBillBatch) MarshalJSON() ([]byte, error) {
	type batch ModelBillBatch
	if b.ImportedBy == "" {
		return json.Marshal(batch(b))
	}
	type line struct {
		ModelBillLine
		ReviewedBy *string `json:"reviewedBy"`
	}
	items := make([]line, len(b.Items))
	for i, item := range b.Items {
		items[i] = line{item, item.ReviewedBy}
	}
	return json.Marshal(struct {
		batch
		PendingReview int64  `json:"pendingReview"`
		Items         []line `json:"items"`
	}{batch(b), b.PendingReview, items})
}

type modelBillAction struct {
	Op       string          `json:"op"`
	Period   string          `json:"period"`
	App      string          `json:"app"`
	BatchID  string          `json:"batchId"`
	Items    []ModelBillItem `json:"items,omitempty"`
	BillID   string          `json:"billId,omitempty"`
	Decision string          `json:"decision,omitempty"`
	Note     string          `json:"note,omitempty"`
}

// ImportModelBills submits 1 to 200 distinct bills once with a backend accounting session.
// Keep batchID stable and read the original batch if the response is lost.
func (c *Client) ImportModelBills(ctx context.Context, period, app, batchID string, items []ModelBillItem) (ModelBillBatch, error) {
	clearResponseRequestID(ctx)
	if len(items) < 1 || len(items) > 200 {
		return ModelBillBatch{}, &APIError{Code: "INVALID_INPUT"}
	}
	// Snapshot the exact values against which the response will be verified.
	bills := make([]ModelBillItem, len(items))
	var seen modelBillKeys
	var total int64
	for i, item := range items {
		if item.ProviderRequestID != nil {
			id := *item.ProviderRequestID
			item.ProviderRequestID = &id
		}
		if !validModelCostRef(item.Ref) || strings.ContainsRune(item.Ref.NodeID, 0) ||
			!validModelCostAmount(item.Billed) || item.Billed > maxAppCount-total ||
			!modelCostBillKey.MatchString(item.BillID) ||
			(item.ProviderRequestID != nil && !modelCostBillKey.MatchString(*item.ProviderRequestID)) ||
			!seen.add(app, item.Ref, item.BillID) {
			return ModelBillBatch{}, &APIError{Code: "INVALID_INPUT"}
		}
		total += item.Billed
		bills[i] = item
	}
	return c.modelBillBatch(ctx, modelBillAction{Op: "import", Period: period, App: app, BatchID: batchID, Items: bills})
}

// ReadModelBillBatch retrieves the current batch without repeating an import or decision.
func (c *Client) ReadModelBillBatch(ctx context.Context, period, app, batchID string) (ModelBillBatch, error) {
	return c.modelBillBatch(ctx, modelBillAction{Op: "batch", Period: period, App: app, BatchID: batchID})
}

// ResolveModelDifference records an "accept" or "reject" decision on a difference
// or a pending review. The server determines the reviewer from the session.
func (c *Client) ResolveModelDifference(ctx context.Context, period, app, batchID, billID, decision, note string) (ModelBillBatch, error) {
	clearResponseRequestID(ctx)
	note = strings.TrimFunc(note, taskSpace)
	if !modelCostBillKey.MatchString(billID) || (decision != "accept" && decision != "reject") || !validModelBillText(note, 256) {
		return ModelBillBatch{}, &APIError{Code: "INVALID_INPUT"}
	}
	return c.modelBillBatch(ctx, modelBillAction{Op: "resolve", Period: period, App: app, BatchID: batchID, BillID: billID, Decision: decision, Note: note})
}

func validModelBillText(value string, limit int) bool {
	return validModelCostText(value, limit) && !strings.ContainsRune(value, 0) && strings.TrimFunc(value, taskSpace) == value
}

func (c *Client) modelBillBatch(ctx context.Context, action modelBillAction) (ModelBillBatch, error) {
	clearResponseRequestID(ctx)
	if !validModelCostText(action.Period, 160) || !modelCostKey.MatchString(action.App) || !modelCostBillKey.MatchString(action.BatchID) {
		return ModelBillBatch{}, &APIError{Code: "INVALID_INPUT"}
	}
	return post(ctx, c, modelCostsPath, action, nil, func(data []byte, out *ModelBillBatch) bool {
		return decodeModelBillBatch(data, action, out)
	})
}

type modelBillKeys struct {
	refs map[ModelCostRef]bool
	ids  map[string]bool
}

func (keys *modelBillKeys) add(app string, ref ModelCostRef, id string) bool {
	if ref.App != app || keys.refs[ref] || keys.ids[id] {
		return false
	}
	if keys.refs == nil {
		keys.refs = make(map[ModelCostRef]bool)
		keys.ids = make(map[string]bool)
	}
	keys.refs[ref], keys.ids[id] = true, true
	return true
}

// Use exact JSON keys and reject duplicates so an import cannot replace an
// amount or original reference by repeating a field.
type modelBillObject inboxFields

func (fields *modelBillObject) UnmarshalJSON(data []byte) error {
	decoder := json.NewDecoder(bytes.NewReader(data))
	if token, err := decoder.Token(); err != nil || token != json.Delim('{') {
		return &APIError{Code: "INVALID_INPUT"}
	}
	values := make(modelBillObject)
	for decoder.More() {
		token, err := decoder.Token()
		key, ok := token.(string)
		var raw json.RawMessage
		if err != nil || !ok || values[key] != nil || decoder.Decode(&raw) != nil {
			return &APIError{Code: "INVALID_INPUT"}
		}
		values[key] = raw
	}
	if token, err := decoder.Token(); err != nil || token != json.Delim('}') {
		return &APIError{Code: "INVALID_INPUT"}
	}
	*fields = values
	return nil
}

// encoding/json replaces lone UTF-16 surrogates with U+FFFD. Reject them
// before decoding so two different dispatch references cannot alias.
var billSurrogateEscapes = regexp.MustCompile(`\\\\|\\u[dD][89a-bA-B][0-9a-fA-F]{2}\\u[dD][c-fC-F][0-9a-fA-F]{2}|\\u[dD][89a-fA-F][0-9a-fA-F]{2}`)

func hasUnpairedBillSurrogate(data []byte) bool {
	for {
		span := billSurrogateEscapes.FindIndex(data)
		if span == nil {
			return false
		}
		if span[1]-span[0] == 6 {
			return true
		}
		data = data[span[1]:]
	}
}

// UnmarshalJSON distinguishes an explicitly zero bill from a missing or null
// amount. Import accepts an optional provider ID. A response always has this field.
func (b *ModelBillItem) UnmarshalJSON(data []byte) error {
	var fields modelBillObject
	var item ModelBillItem
	if !utf8.Valid(data) || hasUnpairedBillSurrogate(data) || json.Unmarshal(data, &fields) != nil || !fields.bill(&item, true) {
		return &APIError{Code: "INVALID_INPUT"}
	}
	*b = item
	return nil
}

func (fields modelBillObject) bill(out *ModelBillItem, input bool) bool {
	var ref modelBillObject
	if json.Unmarshal(fields["ref"], &ref) != nil || !decodeModelCostRef(inboxFields(ref), &out.Ref) || strings.ContainsRune(out.Ref.NodeID, 0) ||
		json.Unmarshal(fields["billId"], &out.BillID) != nil || !modelCostBillKey.MatchString(out.BillID) ||
		!decodeAppCount(fields["billed"], &out.Billed) {
		return false
	}
	id := fields["providerRequestId"]
	if input {
		if len(ref) != 4 {
			return false
		}
		if id == nil {
			return len(fields) == 3
		}
		if len(fields) != 4 || string(id) == "null" {
			return false
		}
	}
	return json.Unmarshal(id, &out.ProviderRequestID) == nil &&
		(out.ProviderRequestID == nil || modelCostBillKey.MatchString(*out.ProviderRequestID))
}

func (fields modelBillObject) line(out *ModelBillLine, importedBy string) bool {
	var item ModelBillItem
	if !fields.bill(&item, false) || json.Unmarshal(fields["status"], &out.Status) != nil ||
		json.Unmarshal(fields["estimated"], &out.Estimated) != nil || json.Unmarshal(fields["delta"], &out.Delta) != nil ||
		json.Unmarshal(fields["reason"], &out.Reason) != nil || json.Unmarshal(fields["note"], &out.Note) != nil {
		return false
	}
	out.Ref, out.BillID, out.Billed, out.ProviderRequestID = item.Ref, item.BillID, item.Billed, item.ProviderRequestID
	if (out.Estimated == nil) != (out.Delta == nil) ||
		(out.Estimated != nil && (!validModelCostAmount(*out.Estimated) || *out.Delta != out.Billed-*out.Estimated)) {
		return false
	}
	decided := out.Status == "accepted" || out.Status == "rejected"
	if (out.Status == "conflict") != (out.Reason != nil) || decided != (out.Note != nil) {
		return false
	}
	if importedBy != "" {
		if out.ProviderRequestID == nil || json.Unmarshal(fields["reviewedBy"], &out.ReviewedBy) != nil || decided != (out.ReviewedBy != nil) ||
			(decided && (!validModelBillText(*out.ReviewedBy, 256) || *out.ReviewedBy == importedBy)) {
			return false
		}
	} else if fields["reviewedBy"] != nil {
		return false
	}
	switch out.Status {
	case "matched":
		return true
	case "pending_review":
		return importedBy != "" && out.Delta != nil && *out.Delta == 0
	case "difference":
		return out.Delta == nil || *out.Delta != 0
	case "accepted", "rejected":
		return validModelBillText(*out.Note, 256)
	case "conflict":
		switch *out.Reason {
		case "MISSING_RECEIPT", "NOT_DISPATCHED", "IN_PROGRESS", "PROVIDER_MISMATCH", "BILL_CONFLICT", "PENDING_DIFFERENCE":
			return true
		}
	}
	return false
}

var statementSHA256 = regexp.MustCompile(`^[a-f0-9]{64}$`)

func (fields modelBillObject) audit(out *ModelBillBatch) bool {
	if fields["importedBy"] == nil {
		return fields["pendingReview"] == nil && fields["statementSha256"] == nil &&
			fields["supplier"] == nil && fields["account"] == nil && fields["currency"] == nil
	}
	return json.Unmarshal(fields["importedBy"], &out.ImportedBy) == nil && validModelBillText(out.ImportedBy, 256) &&
		json.Unmarshal(fields["statementSha256"], &out.StatementSHA256) == nil && statementSHA256.MatchString(out.StatementSHA256) &&
		json.Unmarshal(fields["supplier"], &out.Supplier) == nil && validModelBillText(out.Supplier, 160) &&
		json.Unmarshal(fields["account"], &out.Account) == nil && validModelBillText(out.Account, 160) &&
		json.Unmarshal(fields["currency"], &out.Currency) == nil && out.Currency == "CNY" &&
		decodeAppCount(fields["pendingReview"], &out.PendingReview)
}

func decodeModelBillBatch(data []byte, action modelBillAction, out *ModelBillBatch) bool {
	var fields modelBillObject
	var rows []modelBillObject
	if !utf8.Valid(data) || hasUnpairedBillSurrogate(data) || json.Unmarshal(data, &fields) != nil || fields["error"] != nil ||
		json.Unmarshal(fields["period"], &out.Period) != nil || out.Period != action.Period ||
		json.Unmarshal(fields["app"], &out.App) != nil || out.App != action.App ||
		json.Unmarshal(fields["batchId"], &out.BatchID) != nil || out.BatchID != action.BatchID ||
		json.Unmarshal(fields["items"], &rows) != nil || len(rows) < 1 || len(rows) > 200 ||
		(action.Op == "import" && len(rows) != len(action.Items)) {
		return false
	}
	if !fields.audit(out) {
		return false
	}
	var seen modelBillKeys
	var billed, total int64
	counts := make(map[string]int64)
	resolved := false
	out.Items = make([]ModelBillLine, len(rows))
	for i, fields := range rows {
		line := &out.Items[i]
		if !fields.line(line, out.ImportedBy) || !seen.add(action.App, line.Ref, line.BillID) || line.Billed > maxAppCount-total {
			return false
		}
		total += line.Billed
		if action.Op == "import" {
			item := action.Items[i]
			if line.Ref != item.Ref || line.BillID != item.BillID || line.Billed != item.Billed ||
				!equalModelCostIDs(line.ProviderRequestID, item.ProviderRequestID) {
				return false
			}
		}
		if action.Op == "resolve" && line.BillID == action.BillID {
			resolved = line.Status == action.Decision+"ed" && line.Note != nil && *line.Note == action.Note
		}
		counts[line.Status]++
		if line.Status == "matched" || line.Status == "accepted" {
			billed += line.Billed
		}
	}
	return (action.Op != "resolve" || resolved) &&
		out.PendingReview == counts["pending_review"] &&
		decodeAppCount(fields["matched"], &out.Matched) && out.Matched == counts["matched"] &&
		decodeAppCount(fields["differences"], &out.Differences) && out.Differences == counts["difference"] &&
		decodeAppCount(fields["conflicts"], &out.Conflicts) && out.Conflicts == counts["conflict"] &&
		decodeAppCount(fields["accepted"], &out.Accepted) && out.Accepted == counts["accepted"] &&
		decodeAppCount(fields["rejected"], &out.Rejected) && out.Rejected == counts["rejected"] &&
		decodeAppCount(fields["billed"], &out.Billed) && out.Billed == billed
}
