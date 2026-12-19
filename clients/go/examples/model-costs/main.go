// Backend only. After an uncertain write, read the original receipt or batch.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strconv"

	dshapp "github.com/yuhangwu97/dsh-app-sdk/clients/go"
)

const usage = "Usage: go run ./examples/model-costs COMMAND\n" +
	"  summary PERIOD [APP]\n" +
	"  receipt PERIOD APP REQUEST_ID REVISION NODE_ID\n" +
	"  reconcile PERIOD APP REQUEST_ID REVISION NODE_ID BILL_ID BILLED [PROVIDER_REQUEST_ID]\n" +
	"  import PERIOD APP BATCH_ID  (JSON array on stdin, 1-200 bills, up to 512 KiB)\n" +
	"  batch PERIOD APP BATCH_ID\n" +
	"  resolve PERIOD APP BATCH_ID BILL_ID accept|reject NOTE\n" +
	"Set DSH_APP_URL and DSH_ACCOUNTING_SESSION. BILLED is an integer in millionths of CNY."

type commandError string

func (e commandError) Error() string { return string(e) }

const invalidUsage commandError = "INVALID_USAGE"

func main() {
	if err := run(os.Args[1:]); err != nil {
		var local commandError
		var api *dshapp.APIError
		switch {
		case errors.As(err, &local):
			fmt.Fprintln(os.Stderr, local)
			if local == invalidUsage {
				fmt.Fprintln(os.Stderr, usage)
			}
		case errors.As(err, &api):
			fmt.Fprintln(os.Stderr, api.Code)
			if api.Status == 0 && api.Code == "INVALID_INPUT" {
				fmt.Fprintln(os.Stderr, usage)
			}
		case errors.Is(err, context.DeadlineExceeded):
			fmt.Fprintln(os.Stderr, "TIMEOUT")
		default:
			fmt.Fprintln(os.Stderr, "REQUEST_FAILED")
		}
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) < 2 {
		return invalidUsage
	}
	op, period := args[0], args[1]
	var app, providerRequestID *string
	var ref dshapp.ModelCostRef
	var billed uint64
	switch {
	case op == "summary" && (len(args) == 2 || len(args) == 3):
		if len(args) == 3 {
			app = &args[2]
		}
	case (op == "batch" || op == "import") && len(args) == 4, op == "resolve" && len(args) == 7:
		// Batch commands use a batch ID in place of a single dispatch reference.
	case op == "receipt" && len(args) == 6, op == "reconcile" && (len(args) == 8 || len(args) == 9):
		revision, err := strconv.ParseUint(args[4], 10, 53)
		if err != nil || revision == 0 {
			return invalidUsage
		}
		ref = dshapp.ModelCostRef{App: args[2], RequestID: args[3], Revision: int64(revision), NodeID: args[5]}
		if op == "reconcile" {
			billed, err = strconv.ParseUint(args[7], 10, 53)
			if err != nil {
				return invalidUsage
			}
			if len(args) == 9 {
				providerRequestID = &args[8]
			}
		}
	default:
		return invalidUsage
	}

	url, session := os.Getenv("DSH_APP_URL"), os.Getenv("DSH_ACCOUNTING_SESSION")
	if url == "" || session == "" {
		return commandError("MISSING_CONFIGURATION")
	}
	client, err := dshapp.New(url, session)
	if err != nil {
		return commandError("INVALID_CONFIGURATION")
	}
	ctx := context.Background()
	var result any
	switch op {
	case "summary":
		result, err = client.SummarizeModelCosts(ctx, period, app)
	case "receipt":
		result, err = client.ReadModelCostReceipt(ctx, period, ref)
	case "reconcile":
		result, err = client.ReconcileModelCost(ctx, period, ref, args[6], int64(billed), providerRequestID)
	case "import":
		const limit = 512 << 10
		data, readErr := io.ReadAll(io.LimitReader(os.Stdin, limit+1))
		var items []dshapp.ModelBillItem
		if readErr != nil || len(data) > limit || json.Unmarshal(data, &items) != nil {
			return commandError("INVALID_INPUT")
		}
		result, err = client.ImportModelBills(ctx, period, args[2], args[3], items)
	case "batch":
		result, err = client.ReadModelBillBatch(ctx, period, args[2], args[3])
	case "resolve":
		result, err = client.ResolveModelDifference(ctx, period, args[2], args[3], args[4], args[5], args[6])
	}
	if err != nil {
		return err
	}

	output := json.NewEncoder(os.Stdout)
	output.SetEscapeHTML(false)
	output.SetIndent("", "  ")
	if err := output.Encode(result); err != nil {
		return commandError("OUTPUT_ERROR")
	}
	return nil
}
