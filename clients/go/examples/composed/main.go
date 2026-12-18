// Start node examples/app-server.mjs from the repository root first.
package main

import (
	"context"
	"flag"
	"fmt"
	"log"

	dshapp "github.com/yuhangwu97/dsh-app-sdk/clients/go"
)

func main() {
	jsonOnly := flag.Bool("json", false, "request only the final JSON result")
	flag.Parse()
	client, err := dshapp.New("http://127.0.0.1:4319", "demo")
	if err != nil {
		log.Fatal(err)
	}

	var events []dshapp.AppEventFunc
	if !*jsonOnly {
		events = append(events, func(event dshapp.AppEvent) {
			fmt.Println(event.Type)
		})
	}
	result, err := client.RunApp(context.Background(), dshapp.AppRequest{
		Input: "How long do I have to return an order?",
	}, events...)
	if err != nil {
		log.Fatal(err)
	}
	if result.Status == "pending_approval" {
		fmt.Println(result.RunID, result.Approval.Message)
		return
	}
	fmt.Println(result.Text, result.Citations, result.Receipts)
}
