// Go probe for the synthetic gateway in live-clients.mjs.
package main

import (
	"context"
	"encoding/json"
	"github.com/yuhangwu97/dsh-app-sdk/clients/go"
	"os"
)

func main() {
	c, err := dshapp.New(os.Getenv("DSH_APP_URL"), os.Getenv("DSH_APP_SESSION"))
	if err != nil {
		panic(err)
	}
	answer, err := c.Ask(context.Background(), "实验报告 提交地点", "实验报告的提交地点是哪个教室？请回答完整编号。")
	if err != nil {
		panic(err)
	}
	if err = json.NewEncoder(os.Stdout).Encode(answer); err != nil {
		panic(err)
	}
}
