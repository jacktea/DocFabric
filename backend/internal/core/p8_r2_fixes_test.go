package core

import (
	"sync"
	"testing"
)

func TestEnsurePublicHeadCacheConcurrentInit(t *testing.T) {
	api := &API{}
	const goroutines = 32
	caches := make([]*publicHeadLRU, goroutines)
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := 0; i < goroutines; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-start
			caches[idx] = api.ensurePublicHeadCache()
		}(i)
	}
	close(start)
	wg.Wait()
	if caches[0] == nil {
		t.Fatal("expected non-nil publicHeadCache")
	}
	for i := 1; i < goroutines; i++ {
		if caches[i] != caches[0] {
			t.Fatalf("goroutine %d saw distinct publicHeadCache instance", i)
		}
	}
}

func TestImportImagePipelinePlannedIDsStayStableAcrossDeduplication(t *testing.T) {
	s := &projectSession{
		objects: &objectWriteState{
			planned: map[string]string{},
		},
	}
	// Pass 1 (validation): image A (shaA) then image B (shaB) allocate distinct
	// planned IDs bound to their content hashes.
	p1 := &importImagePipeline{session: s}
	idA1 := p1.plannedEntityID("import-image-shaA", "a")
	idB1 := p1.plannedEntityID("import-image-shaB", "a")
	if idA1 == "" || idB1 == "" || idA1 == idB1 {
		t.Fatalf("expected distinct planned IDs, got %q and %q", idA1, idB1)
	}

	// Pass 2 (authoritative): suppose a concurrent request inserted image A into
	// assets between passes, so image A hits findImportAsset and skips
	// createImportAsset. Image B still resolves to the exact same planned ID
	// instead of shifting to image A's slot.
	p2 := &importImagePipeline{session: s}
	idB2 := p2.plannedEntityID("import-image-shaB", "a")
	if idB2 != idB1 {
		t.Fatalf("expected image B planned ID %q to stay stable after image A deduplication, got %q", idB1, idB2)
	}

	drw1 := p1.plannedEntityID("import-drawing-ph_1", "drw")
	drw2 := p2.plannedEntityID("import-drawing-ph_1", "drw")
	if drw1 == "" || drw1 != drw2 {
		t.Fatalf("expected drawing planned ID stability, got %q vs %q", drw1, drw2)
	}
}
