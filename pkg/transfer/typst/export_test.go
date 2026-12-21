package typst

// MaxDegradedDocsLimitForTest exposes maxDegradedDocsLimit to package typst_test.
func MaxDegradedDocsLimitForTest(totalDocs int, singleDoc bool) int {
	return maxDegradedDocsLimit(totalDocs, singleDoc)
}
