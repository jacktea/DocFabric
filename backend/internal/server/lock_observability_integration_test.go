package server

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

// P8-T027：把 P8-T026 验收里「2 次瞬时采样」的锁等待观测换成持续采样 + 死锁计数
// 差值，并把 ACL 写入放进混合负载。真实路由、真实连接池：ACL 写入持组织行
// FOR UPDATE，文档读/草稿写持 FOR SHARE，两者在同一组织行上相遇；断言整个
// 负载窗口内 deadlocks 差值为 0、没有 5xx，且采样覆盖整个窗口而不是 2 个点。
func TestLockObservabilityIntegration(t *testing.T) {
	if os.Getenv("DOCFABRIC_CORE_INTEGRATION") != "1" {
		t.Skip("run pnpm core:integration for disposable real PostgreSQL + HTTP")
	}
	ctx := context.Background()
	pool, err := pgxpool.New(ctx, "")
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, sql, args...); e != nil {
			t.Fatal(e)
		}
	}
	exec(`INSERT INTO organizations(id,name) VALUES('lob','Lock Watch Org');
INSERT INTO users(id,display_name) VALUES('lobadmin','Lock Watch Admin'),('lobviewer','Lock Watch Viewer');
INSERT INTO organization_memberships VALUES('lob','lobadmin','administrator'),('lob','lobviewer','viewer');
INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('lobp','lob','Lock Watch Project','en','lobm1');
INSERT INTO project_memberships VALUES('lobp','lobadmin','administrator'),('lobp','lobviewer','viewer');
INSERT INTO spaces(id,project_id,name,permission_mode) VALUES('lobs','lobp','Lock Watch Space','restricted');`)

	adminToken := strings.Repeat("lobadmin", 24)
	sum := sha256.Sum256([]byte(adminToken))
	exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(sum[:]), "lobadmin")
	server := httptest.NewServer(NewRouter(pool, core.New(pool)))
	defer server.Close()
	client := &http.Client{Timeout: 30 * time.Second}

	call := func(method, path, body string, headers map[string]string) (int, string, string, error) {
		req, e := http.NewRequest(method, server.URL+"/api/v1"+path, strings.NewReader(body))
		if e != nil {
			return 0, "", "", e
		}
		req.Header.Set("Authorization", "Bearer "+adminToken)
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		res, e := client.Do(req)
		if e != nil {
			return 0, "", "", e
		}
		defer res.Body.Close()
		raw, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(raw), res.Header.Get("ETag"), nil
	}
	mustCall := func(method, path, body string, headers map[string]string, status int, what string) (string, string) {
		t.Helper()
		st, raw, etag, e := call(method, path, body, headers)
		if e != nil {
			t.Fatal(e)
		}
		if st != status {
			t.Fatalf("%s: want %d, got %d: %s", what, status, st, raw)
		}
		return etag, raw
	}
	payload, _ := json.Marshal(map[string]any{"locale": "en", "title": "Lock Watch Doc", "audience": "Public",
		"body": map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{
			map[string]any{"type": "paragraph", "id": "lob-p", "content": []any{
				map[string]any{"type": "text", "text": "lock watch"},
			}},
		}}})
	_, created := mustCall("POST", "/spaces/lobs/documents", string(payload), map[string]string{"Idempotency-Key": "lock-watch-create-0000000"}, 201, "create document")
	var createdBody map[string]any
	if e := json.Unmarshal([]byte(created), &createdBody); e != nil {
		t.Fatalf("create document: %v: %s", e, created)
	}
	deadlocks := func() int64 {
		var n int64
		if e := pool.QueryRow(ctx, "SELECT deadlocks FROM pg_stat_database WHERE datname=current_database()").Scan(&n); e != nil {
			t.Fatal(e)
		}
		return n
	}
	deadlocksBefore := deadlocks()

	// 持续采样（100ms），覆盖整个负载窗口。
	type sample struct {
		waiters   int
		ungranted int
	}
	var mu sync.Mutex
	var samples []sample
	sampling := int32(1)
	var samplerWG sync.WaitGroup
	samplerWG.Add(1)
	go func() {
		defer samplerWG.Done()
		for atomic.LoadInt32(&sampling) == 1 {
			var waiters, ungranted int
			if e := pool.QueryRow(ctx, `SELECT
 (SELECT count(*)::int FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'),
 (SELECT count(*)::int FROM pg_locks WHERE NOT granted)`).Scan(&waiters, &ungranted); e == nil {
				mu.Lock()
				samples = append(samples, sample{waiters, ungranted})
				mu.Unlock()
			}
			time.Sleep(100 * time.Millisecond)
		}
	}()

	// 混合负载：ACL 写入 + 文档读 + 草稿写 + 权限读，四个客户端同时跑。
	docID := createdBody["documentId"].(string)
	var failures int64
	var requests int64
	start := time.Now()
	var wg sync.WaitGroup
	for w := 0; w < 4; w++ {
		wg.Add(1)
		go func(w int) {
			defer wg.Done()
			for i := 0; i < 60; i++ {
				time.Sleep(10 * time.Millisecond)
				var method, path, body string
				var headers map[string]string
				switch (w + i) % 4 {
				case 0: // ACL 写入：组织行 FOR UPDATE
					method, path = "PUT", "/projects/lobp/permissions?spaceId=lobs"
					body = `{"userId":"lobviewer","role":"viewer"}`
					_, _, tag, e := call("GET", path, "", nil)
					if e != nil {
						atomic.AddInt64(&failures, 1)
						continue
					}
					headers = map[string]string{"If-Match": tag}
				case 1: // 文档读：组织行 + 项目行 + 文档行 FOR SHARE
					method, path = "GET", "/documents/"+docID
				case 2: // 草稿写：组织行 FOR SHARE + 文档/变体 FOR UPDATE + outbox INSERT
					method, path = "PUT", "/documents/"+docID+"/draft?locale=en"
					payload, _ := json.Marshal(map[string]any{
						"title": fmt.Sprintf("Lock Watch Doc %d/%d", w, i), "audience": "Public", "expectedApprovedRevision": nil,
						"body": map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{
							map[string]any{"type": "paragraph", "id": "lob-p", "content": []any{
								map[string]any{"type": "text", "text": "lock watch draft"},
							}},
						}}})
					body = string(payload)
					_, _, tag, e := call("GET", path, "", nil)
					if e != nil {
						atomic.AddInt64(&failures, 1)
						continue
					}
					headers = map[string]string{"If-Match": tag}
				case 3: // 权限读：组织行 FOR SHARE
					method, path = "GET", "/projects/lobp/permissions?spaceId=lobs"
				}
				atomic.AddInt64(&requests, 1)
				st, raw, _, e := call(method, path, body, headers)
				if e != nil || st >= 500 {
					atomic.AddInt64(&failures, 1)
					t.Logf("LOCK WATCH failure %s %s -> %d %v %.160s", method, path, st, e, raw)
				}
			}
		}(w)
	}
	wg.Wait()
	elapsed := time.Since(start)
	atomic.StoreInt32(&sampling, 0)
	samplerWG.Wait()

	deadlocksAfter := deadlocks()
	mu.Lock()
	withWaiters, maxWaiters, ungrantedMax := 0, 0, 0
	for _, s := range samples {
		if s.waiters > 0 {
			withWaiters++
		}
		if s.waiters > maxWaiters {
			maxWaiters = s.waiters
		}
		if s.ungranted > ungrantedMax {
			ungrantedMax = s.ungranted
		}
	}
	mu.Unlock()
	// 负载窗口 ≥ 800ms 时，100ms 采样至少覆盖 8 个点（不是 2 个瞬时点）。
	if elapsed < 800*time.Millisecond || len(samples) < 8 {
		t.Fatalf("continuous sampling covered only %d points for %s (want >=8 points over >=800ms)", len(samples), elapsed.Round(time.Millisecond))
	}
	if deadlocksAfter != deadlocksBefore {
		t.Fatalf("deadlocks advanced during the mixed load: %d -> %d", deadlocksBefore, deadlocksAfter)
	}
	if failures != 0 {
		t.Fatalf("%d of %d requests failed (5xx or transport)", failures, requests)
	}
	t.Logf("LOCK WATCH samples=%d with_waiters=%d max_waiters=%d max_ungranted=%d deadlocks=%d->%d requests=%d elapsed=%s",
		len(samples), withWaiters, maxWaiters, ungrantedMax, deadlocksBefore, deadlocksAfter, requests, elapsed.Round(time.Millisecond))
}
