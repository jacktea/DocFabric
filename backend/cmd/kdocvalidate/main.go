// Command kdocvalidate runs the Go side of the shared KDoc fixture matrix and
// prints machine-readable results so scripts/kdoc-validator.test.mjs can
// assert TS/Go agreement on every case in cases.json.
package main

import (
	"encoding/json"
	"fmt"
	"os"

	"github.com/jacktea/DocFabric/backend/internal/kdoc"
)

func main() {
	if len(os.Args) != 3 {
		fmt.Fprintln(os.Stderr, "usage: kdocvalidate <path-to-cases.json> <path-to-schema.json>")
		os.Exit(2)
	}
	report, err := kdoc.RunMatrix(os.Args[1], os.Args[2])
	if err != nil {
		fmt.Fprintf(os.Stderr, "kdocvalidate: %v\n", err)
		os.Exit(1)
	}
	encoded, err := json.Marshal(report)
	if err != nil {
		fmt.Fprintf(os.Stderr, "kdocvalidate: %v\n", err)
		os.Exit(1)
	}
	fmt.Println(string(encoded))
	if !report.OK {
		os.Exit(1)
	}
}
