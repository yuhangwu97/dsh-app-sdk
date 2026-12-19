package dshapp

import (
	"context"
	"encoding/json"
	"regexp"
)

const modelCostsPath = "/v1/model-costs"

var modelCostKey = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,64}$`)
var modelCostBillKey = regexp.MustCompile(`^[a-zA-Z0-9_.:-]{1,160}$`)

// ModelCostRef identifies a model dispatch within an accounting period.
type ModelCostRef struct {
	App       string `json:"app"`
	RequestID string `json:"requestId"`
	NodeID    string `json:"nodeId"`
	Revision  int64  `json:"revision"`
}

// ModelCostRow is one ledger receipt. Amounts are in millionths of CNY.
type ModelCostRow struct {
	Period            string       `json:"period"`
	Ref               ModelCostRef `json:"ref"`
	Provider          string       `json:"provider"`
	Model             string       `json:"model"`
	Status            string       `json:"status"`
	Reserve           int64        `json:"reserve"`
	Usage             *Usage       `json:"usage"`
	Estimated         *int64       `json:"estimated"`
	Billed            *int64       `json:"billed"`
	BillID            *string      `json:"billId"`
	ResponseModel     *string      `json:"responseModel"`
	ProviderRequestID *string      `json:"providerRequestId"`
}

// ModelCostSummary contains ledger totals in millionths of CNY and aggregate usage.
type ModelCostSummary struct {
	Period         string `json:"period"`
	Count          int64  `json:"count"`
	Unknown        int64  `json:"unknown"`
	NotDispatched  int64  `json:"notDispatched"`
	EstimatedCount int64  `json:"estimatedCount"`
	BilledCount    int64  `json:"billedCount"`
	Held           int64  `json:"held"`
	Estimated      int64  `json:"estimated"`
	Billed         int64  `json:"billed"`
	Spent          int64  `json:"spent"`
	Usage          Usage  `json:"usage"`
	UsageCount     int64  `json:"usageCount"`
}

type modelCostAction struct {
	Op                string        `json:"op"`
	Period            string        `json:"period"`
	Ref               *ModelCostRef `json:"ref,omitempty"`
	App               *string       `json:"app,omitempty"`
	BillID            string        `json:"billId,omitempty"`
	Billed            *int64        `json:"billed,omitempty"`
	ProviderRequestID *string       `json:"providerRequestId,omitempty"`
}

// ReadModelCostReceipt reads one receipt using a trusted backend session.
// A missing receipt returns an APIError with code MISSING_RECEIPT.
func (c *Client) ReadModelCostReceipt(ctx context.Context, period string, ref ModelCostRef) (ModelCostRow, error) {
	return c.modelCostRow(ctx, modelCostAction{Op: "receipt", Period: period, Ref: &ref})
}

// SummarizeModelCosts reads a period's totals using a trusted backend session.
// Pass nil for all apps, or point to the ID of one app.
func (c *Client) SummarizeModelCosts(ctx context.Context, period string, app *string) (ModelCostSummary, error) {
	clearResponseRequestID(ctx)
	if !validModelCostText(period, 160) || (app != nil && !modelCostKey.MatchString(*app)) {
		return ModelCostSummary{}, &APIError{Code: "INVALID_INPUT"}
	}
	return post(ctx, c, modelCostsPath, modelCostAction{Op: "summary", Period: period, App: app}, nil,
		func(data []byte, out *ModelCostSummary) bool { return decodeModelCostSummary(data, period, out) })
}

// ReconcileModelCost submits a verified bill once using a trusted backend session.
// Supply the receipt's ProviderRequestID, or nil if the receipt has none.
func (c *Client) ReconcileModelCost(ctx context.Context, period string, ref ModelCostRef, billID string, billed int64, providerRequestID *string) (ModelCostRow, error) {
	clearResponseRequestID(ctx)
	if !modelCostBillKey.MatchString(billID) || !validModelCostAmount(billed) {
		return ModelCostRow{}, &APIError{Code: "INVALID_INPUT"}
	}
	if providerRequestID != nil {
		id := *providerRequestID
		if !modelCostBillKey.MatchString(id) {
			return ModelCostRow{}, &APIError{Code: "INVALID_INPUT"}
		}
		providerRequestID = &id
	}
	return c.modelCostRow(ctx, modelCostAction{
		Op: "reconcile", Period: period, Ref: &ref, BillID: billID, Billed: &billed, ProviderRequestID: providerRequestID,
	})
}

func (c *Client) modelCostRow(ctx context.Context, action modelCostAction) (ModelCostRow, error) {
	clearResponseRequestID(ctx)
	ref := *action.Ref
	if !validModelCostText(action.Period, 160) || !validModelCostRef(ref) {
		return ModelCostRow{}, &APIError{Code: "INVALID_INPUT"}
	}
	return post(ctx, c, modelCostsPath, action, nil, func(data []byte, out *ModelCostRow) bool {
		if !decodeModelCostRow(data, action.Period, ref, out) {
			return false
		}
		if action.Op != "reconcile" {
			return true
		}
		return out.Status == "billed" && out.BillID != nil && *out.BillID == action.BillID &&
			*out.Billed == *action.Billed && equalModelCostIDs(out.ProviderRequestID, action.ProviderRequestID)
	})
}

func validModelCostText(value string, limit int) bool {
	return value != "" && appLength(value, limit)
}

func validModelCostAmount(value int64) bool {
	return value >= 0 && value <= maxAppCount
}

func validModelCostRef(ref ModelCostRef) bool {
	return modelCostKey.MatchString(ref.App) && modelCostKey.MatchString(ref.RequestID) &&
		validModelCostText(ref.NodeID, 160) && ref.Revision > 0 && ref.Revision <= maxAppCount
}

func decodeModelCostRef(fields inboxFields, out *ModelCostRef) bool {
	return json.Unmarshal(fields["app"], &out.App) == nil &&
		json.Unmarshal(fields["requestId"], &out.RequestID) == nil &&
		json.Unmarshal(fields["nodeId"], &out.NodeID) == nil &&
		decodeAppCount(fields["revision"], &out.Revision) && validModelCostRef(*out)
}

func equalModelCostIDs(left, right *string) bool {
	if left == nil || right == nil {
		return left == right
	}
	return *left == *right
}

func decodeModelCostRow(data []byte, period string, ref ModelCostRef, out *ModelCostRow) bool {
	var fields, refFields inboxFields
	if json.Unmarshal(data, &fields) != nil || fields["error"] != nil ||
		json.Unmarshal(fields["period"], &out.Period) != nil || out.Period != period ||
		json.Unmarshal(fields["ref"], &refFields) != nil ||
		!decodeModelCostRef(refFields, &out.Ref) || out.Ref != ref ||
		json.Unmarshal(fields["provider"], &out.Provider) != nil || !modelCostKey.MatchString(out.Provider) ||
		json.Unmarshal(fields["model"], &out.Model) != nil || !validModelCostText(out.Model, 100) ||
		json.Unmarshal(fields["status"], &out.Status) != nil || !decodeAppCount(fields["reserve"], &out.Reserve) {
		return false
	}
	if json.Unmarshal(fields["estimated"], &out.Estimated) != nil ||
		(out.Estimated != nil && !validModelCostAmount(*out.Estimated)) ||
		json.Unmarshal(fields["billed"], &out.Billed) != nil ||
		(out.Billed != nil && !validModelCostAmount(*out.Billed)) ||
		json.Unmarshal(fields["billId"], &out.BillID) != nil ||
		(out.BillID != nil && !modelCostBillKey.MatchString(*out.BillID)) ||
		json.Unmarshal(fields["responseModel"], &out.ResponseModel) != nil ||
		(out.ResponseModel != nil && !validModelCostText(*out.ResponseModel, 100)) ||
		json.Unmarshal(fields["providerRequestId"], &out.ProviderRequestID) != nil ||
		(out.ProviderRequestID != nil && !modelCostBillKey.MatchString(*out.ProviderRequestID)) {
		return false
	}
	if usage := fields["usage"]; string(usage) != "null" {
		out.Usage = new(Usage)
		if !decodeConversationUsage(usage, out.Usage) {
			return false
		}
	}
	switch out.Status {
	case "unknown":
		return out.Billed == nil && out.Estimated == nil
	case "not_dispatched":
		return out.Billed != nil && *out.Billed == 0 && out.BillID == nil
	case "estimated":
		return out.Estimated != nil && out.Billed == nil
	case "billed":
		return out.Billed != nil
	default:
		return false
	}
}

func decodeModelCostSummary(data []byte, period string, out *ModelCostSummary) bool {
	var fields inboxFields
	return json.Unmarshal(data, &fields) == nil && fields["error"] == nil &&
		json.Unmarshal(fields["period"], &out.Period) == nil && out.Period == period &&
		decodeAppCount(fields["count"], &out.Count) && decodeAppCount(fields["unknown"], &out.Unknown) &&
		decodeAppCount(fields["notDispatched"], &out.NotDispatched) &&
		decodeAppCount(fields["estimatedCount"], &out.EstimatedCount) &&
		decodeAppCount(fields["billedCount"], &out.BilledCount) &&
		decodeAppCount(fields["held"], &out.Held) && decodeAppCount(fields["estimated"], &out.Estimated) &&
		decodeAppCount(fields["billed"], &out.Billed) && decodeAppCount(fields["spent"], &out.Spent) &&
		decodeConversationUsage(fields["usage"], &out.Usage) && decodeAppCount(fields["usageCount"], &out.UsageCount) &&
		out.Count == out.Unknown+out.NotDispatched+out.EstimatedCount+out.BilledCount &&
		out.Spent == out.Estimated+out.Billed && out.UsageCount <= out.Count &&
		(out.UsageCount != 0 || out.Usage.TotalTokens == 0)
}
