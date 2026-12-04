// identity-bootstrap is a trusted operator command, never an HTTP registration
// endpoint. It creates or repairs the first Organization administrator, an
// optional local console password and a bearer credential for automation or
// break-glass use. The raw password and bearer token are printed only after a
// successful commit.
package main

import (
	"fmt"
	"os"

	"github.com/jacktea/DocFabric/backend/internal/bootstrap"
)

func main() {
	if err := bootstrap.Run(os.Args[1:], os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "identity bootstrap failed:", err)
		os.Exit(1)
	}
}
