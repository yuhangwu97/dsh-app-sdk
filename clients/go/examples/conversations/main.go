// From clients/go, run go run ./examples/conversations with the chosen command.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"unicode/utf8"

	dshapp "github.com/yuhangwu97/dsh-app-sdk/clients/go"
)

const usage = "Usage: go run ./examples/conversations [--cards] COMMAND\n" +
	"  list | read THREAD | turn THREAD TURN | send THREAD TURN INPUT | answer THREAD TURN QUESTION_ID\n" +
	"  review THREAD TURN OWNER DECISION | cancel THREAD TURN\n" +
	"Set DSH_APP_URL and DSH_APP_SESSION. For answer, provide one UTF-8 JSON object (up to 2 MiB) on stdin, then EOF."

const maxAnswerBytes = 2 * 1024 * 1024

var argumentCounts = map[string]int{
	"list": 0, "read": 1, "turn": 2, "send": 3, "answer": 3, "review": 4, "cancel": 2,
}

type commandError string

func (e commandError) Error() string { return string(e) }

const (
	invalidUsage     commandError = "INVALID_USAGE"
	invalidAnswer    commandError = "INVALID_ANSWER"
	questionMismatch commandError = "QUESTION_MISMATCH"
)

func main() {
	if err := run(os.Args[1:]); err != nil {
		var local commandError
		var api *dshapp.APIError
		switch {
		case errors.As(err, &local):
			fmt.Fprintln(os.Stderr, string(local))
			if local == invalidUsage {
				fmt.Fprintln(os.Stderr, usage)
			}
		case errors.As(err, &api):
			// The conversation SDK exposes a fixed set of public error codes.
			fmt.Fprintln(os.Stderr, api.Code)
		case errors.Is(err, context.DeadlineExceeded):
			fmt.Fprintln(os.Stderr, "TIMEOUT")
		default:
			fmt.Fprintln(os.Stderr, "REQUEST_FAILED")
		}
		os.Exit(1)
	}
}

func run(args []string) error {
	cards := false
	for len(args) > 0 && args[0] == "--cards" {
		cards = true
		args = args[1:]
	}
	if len(args) == 0 {
		return invalidUsage
	}
	if count, ok := argumentCounts[args[0]]; !ok || len(args)-1 != count {
		return invalidUsage
	}

	url, session := os.Getenv("DSH_APP_URL"), os.Getenv("DSH_APP_SESSION")
	if url == "" || session == "" {
		return commandError("MISSING_CONFIGURATION")
	}
	client, err := dshapp.New(url, session)
	if err != nil {
		return commandError("INVALID_CONFIGURATION")
	}
	if cards {
		client = client.WithCards()
	}
	result, err := execute(context.Background(), client, args)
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

func execute(ctx context.Context, client *dshapp.Client, args []string) (any, error) {
	switch args[0] {
	case "list":
		return client.ListConversations(ctx)
	case "read":
		return client.ReadConversation(ctx, args[1])
	case "turn":
		return client.ReadConversationTurn(ctx, args[1], args[2])
	case "send":
		return client.SendConversation(ctx, args[1], args[2], args[3])
	case "answer":
		return answer(ctx, client, args[1], args[2], args[3])
	case "review":
		return client.ReviewConversation(ctx, args[1], args[2], args[3], args[4])
	case "cancel":
		return client.CancelConversation(ctx, args[1], args[2])
	}
	return nil, invalidUsage
}

func answer(ctx context.Context, client *dshapp.Client, thread, turnID, questionID string) (dshapp.ConversationSnapshot, error) {
	answers, err := readAnswers(os.Stdin)
	if err != nil {
		return dshapp.ConversationSnapshot{}, err
	}
	snapshot, err := client.ReadConversation(ctx, thread)
	if err != nil {
		return dshapp.ConversationSnapshot{}, err
	}
	for _, turn := range snapshot.Turns {
		question := turn.Question
		if turn.ID != turnID || turn.Status != "waiting_input" || question == nil || question.ID != questionID {
			continue
		}
		if err := question.ValidateAnswers(answers); err != nil {
			return dshapp.ConversationSnapshot{}, invalidAnswer
		}
		return client.AnswerConversation(ctx, thread, turnID, questionID, answers)
	}
	return dshapp.ConversationSnapshot{}, questionMismatch
}

func readAnswers(input io.Reader) (dshapp.ConversationAnswers, error) {
	data, err := io.ReadAll(io.LimitReader(input, maxAnswerBytes+1))
	if err != nil || len(data) > maxAnswerBytes || !utf8.Valid(data) || hasUnpairedSurrogate(data) {
		return nil, invalidAnswer
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	if token, err := decoder.Token(); err != nil || token != json.Delim('{') {
		return nil, invalidAnswer
	}
	answers := dshapp.ConversationAnswers{}
	for decoder.More() {
		key, err := decoder.Token()
		name, ok := key.(string)
		if _, exists := answers[name]; err != nil || !ok || exists {
			return nil, invalidAnswer
		}
		var value any
		if err := decoder.Decode(&value); err != nil {
			return nil, invalidAnswer
		}
		switch value := value.(type) {
		case string:
			answers[name] = value
		case []any:
			items := make([]string, len(value))
			for i, item := range value {
				text, ok := item.(string)
				if !ok {
					return nil, invalidAnswer
				}
				items[i] = text
			}
			answers[name] = items
		default:
			return nil, invalidAnswer
		}
	}
	if token, err := decoder.Token(); err != nil || token != json.Delim('}') {
		return nil, invalidAnswer
	}
	if _, err := decoder.Token(); err != io.EOF {
		return nil, invalidAnswer
	}
	return answers, nil
}

// Match escaped backslashes and UTF-16 pairs before matching lone surrogates.
// encoding/json otherwise silently replaces a lone surrogate in user input.
var surrogateEscapes = regexp.MustCompile(`\\\\|\\u[dD][89a-bA-B][0-9a-fA-F]{2}\\u[dD][c-fC-F][0-9a-fA-F]{2}|\\u[dD][89a-fA-F][0-9a-fA-F]{2}`)

func hasUnpairedSurrogate(data []byte) bool {
	for {
		span := surrogateEscapes.FindIndex(data)
		if span == nil {
			return false
		}
		if span[1]-span[0] == 6 {
			return true
		}
		data = data[span[1]:]
	}
}
