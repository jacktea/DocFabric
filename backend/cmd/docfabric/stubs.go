package main

// Temporary command stubs. Each is replaced by its P3-T058/T059/T060
// implementation; keeping them here lets the P3-T057 CLI base compile and be
// tested independently.
func (a *App) runDoc(args []string) int {
	return a.reportError(usageErrorf("doc sync is not implemented yet"))
}

func (a *App) runSite(args []string) int {
	return a.reportError(usageErrorf("site build is not implemented yet"))
}

func (a *App) runMCP(args []string) int {
	return a.reportError(usageErrorf("mcp bridge is not implemented yet"))
}
