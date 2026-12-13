// A local DSH client. Use Tools and Call from Go without starting an HTTP server.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"time"
)

type Tool struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	InputSchema json.RawMessage `json:"inputSchema"`
}
type Result struct {
	Tool string `json:"tool"`
	Text string `json:"text"`
}

func runDSH(ctx context.Context, input []byte, result any, args ...string) error {
	cmd := exec.CommandContext(ctx, "node", append([]string{"app.mjs"}, args...)...)
	cmd.Stdin = bytes.NewReader(input)
	cmd.Stderr = os.Stderr
	data, err := cmd.Output()
	if err != nil {
		return err
	}
	return json.Unmarshal(data, result)
}

func Tools(ctx context.Context) ([]Tool, error) {
	tools := []Tool{}
	err := runDSH(ctx, nil, &tools, "tools")
	return tools, err
}

func Call(ctx context.Context, name string, args map[string]any) (Result, error) {
	var result Result
	data, err := json.Marshal(args)
	if err != nil {
		return result, err
	}
	err = runDSH(ctx, data, &result, "call", name, "-")
	return result, err
}

func example(ctx context.Context, args []string) (any, error) {
	if len(args) == 0 || (len(args) == 1 && args[0] == "tools") {
		return Tools(ctx)
	}
	if (len(args) != 2 && !(len(args) == 3 && args[2] == "args.json")) || args[0] != "call" {
		return nil, errors.New("use tools or call TOOL args.json")
	}
	raw, err := os.ReadFile("args.json")
	if err != nil {
		return nil, err
	}
	input := map[string]any{}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if !json.Valid(raw) || decoder.Decode(&input) != nil || input == nil {
		return nil, errors.New("expected a JSON object in args.json")
	}
	return Call(ctx, args[1], input)
}

func main() {
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()
	result, err := example(ctx, os.Args[1:])
	if err == nil {
		out := json.NewEncoder(os.Stdout)
		out.SetIndent("", "  ")
		err = out.Encode(result)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
