// Command kdocmigrate runs the Go migration fixture for cross-end comparison.
package main

import (
	"encoding/json"
	"fmt"
	"os"

	"github.com/jacktea/DocFabric/backend/internal/kdoc"
)

func main() {
	if len(os.Args) != 3 {
		fmt.Fprintln(os.Stderr, "usage: kdocmigrate <path-to-migration-cases.json> <path-to-schema.json>")
		os.Exit(2)
	}
	report, err := kdoc.RunMigrationMatrix(os.Args[1], os.Args[2])
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	encoded, err := json.Marshal(report)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fmt.Println(string(encoded))
	if !report.OK {
		os.Exit(1)
	}
}
