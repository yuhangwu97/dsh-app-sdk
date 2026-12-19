package dshapp

import (
	"encoding/json"
	"slices"
)

// ChatCard contains the gateway's approved scalar fields for a business card.
type ChatCard struct {
	Tool string         `json:"tool"`
	Data map[string]any `json:"data"`
}

func cardKey(key string) bool {
	return toolName.MatchString(key) && key != "constructor" && key != "prototype" && key != "toJSON"
}

// A nil receipts slice selects strict conversation decoding. Composed runs
// retain only valid cards backed by a receipt from the current run.
func decodeCards(raw json.RawMessage, receipts []string) ([]ChatCard, bool) {
	if len(raw) == 0 {
		return nil, true
	}
	strict := receipts == nil
	var rows []json.RawMessage
	if json.Unmarshal(raw, &rows) != nil || rows == nil || len(rows) > 8 {
		return nil, !strict
	}
	var cards []ChatCard
	if strict {
		cards = make([]ChatCard, 0, len(rows))
	}
	for _, row := range rows {
		card, ok := decodeCard(row)
		if !ok || (!strict && !slices.Contains(receipts, card.Tool)) {
			if strict {
				return nil, false
			}
			continue
		}
		cards = append(cards, card)
	}
	return cards, true
}

func decodeCard(raw json.RawMessage) (ChatCard, bool) {
	var card ChatCard
	var fields, data map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil ||
		json.Unmarshal(fields["tool"], &card.Tool) != nil || !cardKey(card.Tool) ||
		json.Unmarshal(fields["data"], &data) != nil || len(data) == 0 || len(data) > 16 {
		return ChatCard{}, false
	}
	card.Data = make(map[string]any, len(data))
	for key, raw := range data {
		var value any
		// JSON decoding into any rejects numbers outside the finite float64 range.
		if !cardKey(key) || json.Unmarshal(raw, &value) != nil {
			return ChatCard{}, false
		}
		switch value := value.(type) {
		case nil, bool, float64:
		case string:
			if !appLength(value, 1024) {
				return ChatCard{}, false
			}
		default:
			return ChatCard{}, false
		}
		card.Data[key] = value
	}
	return card, true
}
