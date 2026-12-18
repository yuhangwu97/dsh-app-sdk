package main

import (
	"context"
	"fmt"
	"log"
	"os"

	dshapp "github.com/yuhangwu97/dsh-app-sdk/clients/go"
)

func main() {
	client, err := dshapp.New(os.Getenv("DSH_APP_URL"), os.Getenv("DSH_APP_SESSION"))
	if err != nil {
		log.Fatal(err)
	}
	answer, err := client.AskQuestion(context.Background(), "How long do I have to return an order?")
	if err != nil {
		log.Fatal(err)
	}
	fmt.Println(answer.Answer, answer.Citations)
}
