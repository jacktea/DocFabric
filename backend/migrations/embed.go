package migrations

import "embed"

// FS embeds the ordered PostgreSQL migration manifest and SQL files.
//
//go:embed manifest.json *.sql
var FS embed.FS
