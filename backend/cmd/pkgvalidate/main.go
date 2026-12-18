// Command pkgvalidate runs the Go side of the shared @docfabric/package-schema
// fixture matrix so scripts/package-contract.test.mjs can assert TS/Go parity.
package main

import (
	"encoding/json"
	"fmt"
	"os"

	"github.com/jacktea/DocFabric/backend/internal/transfer/pkgschema"
)

func main() {
	if len(os.Args) != 2 {
		fmt.Fprintln(os.Stderr, "usage: pkgvalidate <path-to-cases.json>")
		os.Exit(2)
	}
	report, err := pkgschema.RunMatrix(os.Args[1])
	if err != nil {
		fmt.Fprintf(os.Stderr, "pkgvalidate: %v\n", err)
		os.Exit(1)
	}
	encoded, err := json.Marshal(report)
	if err != nil {
		fmt.Fprintf(os.Stderr, "pkgvalidate: %v\n", err)
		os.Exit(1)
	}
	fmt.Println(string(encoded))
	if !report.OK {
		os.Exit(1)
	}
}
