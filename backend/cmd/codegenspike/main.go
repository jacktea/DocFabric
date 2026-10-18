// Local fixture probe. Never a production server entry point.
package main

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"

	"github.com/jacktea/DocFabric/backend/internal/codegenspike"
)

func main() {
	if len(os.Args) != 2 {
		fmt.Fprintln(os.Stderr, "usage: codegenspike fixture.json")
		os.Exit(1)
	}
	data, err := os.ReadFile(os.Args[1])
	if err != nil {
		panic(err)
	}
	var exchanges []codegenspike.Exchange
	if err := json.Unmarshal(data, &exchanges); err != nil {
		panic(err)
	}
	server := httptest.NewServer(codegenspike.Handler(exchanges))
	defer server.Close()
	fmt.Println(server.URL)
	// EOF on stdin shuts down; the controlling test also kills on failure.
	var stop string
	_, _ = fmt.Fscanln(os.Stdin, &stop)
}
