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
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

// P8-T027 锁序回归。一个事务必须在取得任何其他行锁之前先取得组织行锁：
// 只读路径持有组织行 FOR SHARE 之后，「先持有别的行、再请求组织行」的路径会与
// 持组织行 FOR UPDATE 的 ACL 写入互等成环（40P01 -> 500）。
//
// 每个场景用一把由测试事务持有的闸门锁把先发出的请求精确停在持锁点，再发出
// 第二个请求并等它也进入锁等待，然后放闸。交错不依赖调度：先发的请求一定
// 已经持有它先取的行锁，后发的请求一定停在它被挡住的那把锁上。
func TestLockOrderInterleavingIntegration(t *testing.T) {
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

	exec(`INSERT INTO organizations(id,name) VALUES('clo','Lock Order Org');
INSERT INTO users(id,display_name) VALUES('cloadmin','Lock Order Admin');
INSERT INTO organization_memberships VALUES('clo','cloadmin','administrator');
INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('clop','clo','Lock Order Project','en','clom1');
INSERT INTO project_memberships VALUES('clop','cloadmin','administrator');`)

	adminToken := strings.Repeat("cloadmin", 24)
	sum := sha256.Sum256([]byte(adminToken))
	exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(sum[:]), "cloadmin")
	server := httptest.NewServer(NewRouter(pool, core.New(pool)))
	defer server.Close()
	client := &http.Client{Timeout: 60 * time.Second}

	type reply struct {
		status int
		body   map[string]any
		raw    string
		etag   string
	}
	call := func(method, path, body string, headers map[string]string) (reply, error) {
		req, e := http.NewRequest(method, server.URL+"/api/v1"+path, strings.NewReader(body))
		if e != nil {
			return reply{}, e
		}
		req.Header.Set("Authorization", "Bearer "+adminToken)
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		for key, value := range headers {
			req.Header.Set(key, value)
		}
		res, e := client.Do(req)
		if e != nil {
			return reply{}, e
		}
		defer res.Body.Close()
		raw, _ := io.ReadAll(res.Body)
		decoded := map[string]any{}
		if len(raw) > 0 {
			if e = json.Unmarshal(raw, &decoded); e != nil {
				return reply{}, fmt.Errorf("%d %s: %s", res.StatusCode, path, raw)
			}
		}
		return reply{status: res.StatusCode, body: decoded, raw: string(raw), etag: res.Header.Get("ETag")}, nil
	}
	mustCall := func(method, path, body string, headers map[string]string, status int, what string) reply {
		t.Helper()
		r, e := call(method, path, body, headers)
		if e != nil {
			t.Fatal(e)
		}
		if r.status != status {
			t.Fatalf("%s: want %d, got %d: %s", what, status, r.status, r.raw)
		}
		return r
	}
	getTag := func(path string) map[string]string {
		t.Helper()
		return map[string]string{"If-Match": mustCall("GET", path, "", nil, 200, "get "+path).etag}
	}
	kdoc := func(id, text string) map[string]any {
		return map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{
			map[string]any{"type": "paragraph", "id": id, "content": []any{map[string]any{"type": "text", "text": text}}},
		}}
	}
	// createDocument 走真实接口，保证变体与树节点齐全；trashed 为真时再移入回收站。
	createDocument := func(space, title string, trashed bool) string {
		t.Helper()
		payload, _ := json.Marshal(map[string]any{
			"locale": "en", "title": title, "audience": "Public", "body": kdoc("lock-order-"+space, title),
		})
		created := mustCall("POST", "/spaces/"+space+"/documents", string(payload), map[string]string{
			"Idempotency-Key": fmt.Sprintf("lock-order-create-%s-000000000", space),
		}, 201, "create document "+space)
		id := created.body["documentId"].(string)
		if trashed {
			mustCall("DELETE", "/documents/"+id, "{}", getTag("/documents/"+id), 200, "trash document "+id)
		}
		return id
	}
	trashedTag := func(space, id string) map[string]string {
		t.Helper()
		list := mustCall("GET", "/spaces/"+space+"/trash", "", nil, 200, "list trash "+space)
		for _, item := range list.body["documents"].([]any) {
			entry := item.(map[string]any)
			if entry["documentId"] == id {
				return map[string]string{"If-Match": entry["etag"].(string)}
			}
		}
		t.Fatalf("%s not listed in the trash of %s", id, space)
		return nil
	}

	type lockOrderRequest struct {
		name, method, path, body string
		headers                  map[string]string
	}
	type lockOrderCase struct {
		name       string
		holderSQL  string
		holderArgs []any
		a, b       lockOrderRequest
	}
	type scenario struct {
		name    string
		prepare func(n int) lockOrderCase
	}
	teamGrant := func(team string) lockOrderRequest {
		return lockOrderRequest{"teamGrant", "PUT", "/projects/clop/permissions", fmt.Sprintf(`{"teamId":"%s","role":"viewer"}`, team),
			getTag("/projects/clop/permissions")}
	}
	scenarios := []scenario{
		// 评审记录的窗口：团队改名先持 teams 行再请求组织行；团队授权写入先持
		// 组织行（FOR UPDATE）再经外键检查请求 teams 行。
		{"teamRenameVsTeamGrant", func(n int) lockOrderCase {
			team := fmt.Sprintf("clot%d", n)
			exec("INSERT INTO teams(id,organization_id,name,metadata_version) VALUES($1,'clo',$2,$3)", team, fmt.Sprintf("Lock Order Team %d", n), fmt.Sprintf("clotv%d", n))
			return lockOrderCase{
				name: "teamRenameVsTeamGrant", holderSQL: "SELECT 1 FROM teams WHERE id=$1 FOR UPDATE", holderArgs: []any{team},
				a: lockOrderRequest{"teamRename", "PUT", "/teams/" + team, fmt.Sprintf(`{"name":"Lock Order Team Renamed %d"}`, n), getTag("/teams/" + team)},
				b: teamGrant(team),
			}
		}},
		// 同一个不变量在文档侧：删除文档先持 documents 行再请求组织行；修改该
		// 文档的权限模式先持组织行（FOR UPDATE）再请求 documents 行。
		{"trashDocumentVsDocumentMode", func(n int) lockOrderCase {
			space := fmt.Sprintf("clotd%d", n)
			exec("INSERT INTO spaces(id,project_id,name) VALUES($1,'clop',$2)", space, fmt.Sprintf("Lock Order Space %d", n))
			id := createDocument(space, fmt.Sprintf("Lock Order Doc %d", n), false)
			return lockOrderCase{
				name: "trashDocumentVsDocumentMode", holderSQL: "SELECT 1 FROM documents WHERE id=$1 FOR UPDATE", holderArgs: []any{id},
				a: lockOrderRequest{"trashDocument", "DELETE", "/documents/" + id, "{}", getTag("/documents/" + id)},
				b: lockOrderRequest{"documentMode", "PUT", "/projects/clop/permissions?documentId=" + id, `{"mode":"custom"}`, getTag("/projects/clop/permissions?documentId=" + id)},
			}
		}},
		// 恢复回收站文档先持 documents 行再请求组织行；清空回收站先持组织行
		// （FOR UPDATE）与空间行，再按 id 顺序请求回收站文档行。
		{"restoreDocumentVsEmptyTrash", func(n int) lockOrderCase {
			space := fmt.Sprintf("clort%d", n)
			exec("INSERT INTO spaces(id,project_id,name) VALUES($1,'clop',$2)", space, fmt.Sprintf("Lock Order Space %d", n))
			id := createDocument(space, fmt.Sprintf("Lock Order Trashed Doc %d", n), true)
			return lockOrderCase{
				name: "restoreDocumentVsEmptyTrash", holderSQL: "SELECT 1 FROM documents WHERE id=$1 FOR UPDATE", holderArgs: []any{id},
				a: lockOrderRequest{"restoreDocument", "POST", "/documents/" + id + "/restore", "", trashedTag(space, id)},
				b: lockOrderRequest{"emptyTrash", "POST", "/spaces/" + space + "/trash/empty", `{"confirm":true}`, nil},
			}
		}},
		// 同一个不变量在读路径上：读取单个文档原先先持 documents 行再请求
		// 组织行与项目行；创建文档变体先持项目行（FOR UPDATE）再请求 documents 行。
		{"readDocumentVsCreateVariant", func(n int) lockOrderCase {
			space := fmt.Sprintf("clorv%d", n)
			exec("INSERT INTO spaces(id,project_id,name) VALUES($1,'clop',$2)", space, fmt.Sprintf("Lock Order Space %d", n))
			id := createDocument(space, fmt.Sprintf("Lock Order Read Doc %d", n), false)
			payload, _ := json.Marshal(map[string]any{
				"locale": "zh-CN", "title": fmt.Sprintf("Lock Order Read Doc %d zh", n), "audience": "Public",
				"body": kdoc("lock-order-variant-"+space, "variant"),
			})
			return lockOrderCase{
				name: "readDocumentVsCreateVariant", holderSQL: "SELECT 1 FROM documents WHERE id=$1 FOR UPDATE", holderArgs: []any{id},
				a: lockOrderRequest{"readDocument", "GET", "/documents/" + id, "", nil},
				b: lockOrderRequest{"createVariant", "POST", "/documents/" + id + "/variants", string(payload), map[string]string{
					"Idempotency-Key": fmt.Sprintf("lock-order-variant-%s-0000000000", space),
				}},
			}
		}},
		// 评审原话的路径：保存草稿与读取权限都是 组织 -> 项目 -> 文档，两种先后
		// 都不应死锁；保留为回归。
		{"saveDraftVsReadPermissions", func(n int) lockOrderCase {
			space := fmt.Sprintf("closd%d", n)
			exec("INSERT INTO spaces(id,project_id,name) VALUES($1,'clop',$2)", space, fmt.Sprintf("Lock Order Space %d", n))
			id := createDocument(space, fmt.Sprintf("Lock Order Draft Doc %d", n), false)
			payload, _ := json.Marshal(map[string]any{
				"title": fmt.Sprintf("Lock Order Draft Doc %d saved", n), "audience": "Public", "expectedApprovedRevision": nil,
				"body": kdoc("lock-order-saved-"+space, "saved"),
			})
			return lockOrderCase{
				name: "saveDraftVsReadPermissions", holderSQL: "SELECT 1 FROM documents WHERE id=$1 FOR UPDATE", holderArgs: []any{id},
				a: lockOrderRequest{"saveDraft", "PUT", "/documents/" + id + "/draft?locale=en", string(payload), getTag("/documents/" + id + "/draft?locale=en")},
				b: lockOrderRequest{"readPermissions", "GET", "/projects/clop/permissions?documentId=" + id, "", nil},
			}
		}},
	}

	// interleave 让 first 停在闸门锁上并确认它已持有先取的行锁，再让 second
	// 进入锁等待，然后放闸。两个请求都必须以非 5xx 结束。
	interleave := func(c lockOrderCase, first, second lockOrderRequest) {
		t.Helper()
		label := c.name + "[" + first.name + "," + second.name + "]"
		holder, e := pool.Acquire(ctx)
		if e != nil {
			t.Fatal(e)
		}
		defer holder.Release()
		if _, e = holder.Exec(ctx, "BEGIN"); e != nil {
			t.Fatal(e)
		}
		defer func() { _, _ = holder.Exec(ctx, "ROLLBACK") }()
		if _, e = holder.Exec(ctx, c.holderSQL, c.holderArgs...); e != nil {
			t.Fatal(e)
		}
		var holderPID int
		if e = holder.QueryRow(ctx, "SELECT pg_backend_pid()").Scan(&holderPID); e != nil {
			t.Fatal(e)
		}
		type outcome struct {
			reply
			request lockOrderRequest
			err     error
		}
		launch := func(r lockOrderRequest) <-chan outcome {
			done := make(chan outcome, 1)
			go func() {
				res, e := call(r.method, r.path, r.body, r.headers)
				done <- outcome{res, r, e}
			}()
			return done
		}
		firstDone := launch(first)
		var secondDone <-chan outcome
		// waitLocked 等待 count 个会话处于锁等待；blocker 非零时还要求其中至少
		// 一个正被该后端挡住。交错没有形成时带上两个请求此刻的结果。
		waitLocked := func(count, blocker int) {
			t.Helper()
			deadline := time.Now().Add(15 * time.Second)
			for {
				var blocked, byHolder int
				e := pool.QueryRow(ctx, `SELECT count(*),count(*) FILTER (WHERE $2 = ANY(pg_blocking_pids(a.pid)))
  FROM pg_stat_activity a WHERE a.datname=current_database() AND a.wait_event_type='Lock' AND a.pid<>$1`, holderPID, blocker).Scan(&blocked, &byHolder)
				if e != nil {
					t.Fatal(e)
				}
				if blocked >= count && (blocker == 0 || byHolder >= 1) {
					return
				}
				if time.Now().After(deadline) {
					finished := ""
					for _, pending := range []struct {
						name string
						done <-chan outcome
					}{{first.name, firstDone}, {second.name, secondDone}} {
						if pending.done == nil {
							continue
						}
						select {
						case out := <-pending.done:
							finished += fmt.Sprintf(" %s finished: status=%d err=%v body=%.200s", pending.name, out.status, out.err, out.raw)
						default:
						}
					}
					t.Fatalf("%s: interleave did not form (waiting=%d, blocked by holder=%d, want %d/%d)%s", label, blocked, byHolder, count, count, finished)
				}
				time.Sleep(20 * time.Millisecond)
			}
		}
		waitLocked(1, holderPID)
		secondDone = launch(second)
		waitLocked(2, 0)
		if _, e = holder.Exec(ctx, "ROLLBACK"); e != nil {
			t.Fatal(e)
		}
		results := make([]outcome, 0, 2)
		for _, done := range []<-chan outcome{firstDone, secondDone} {
			select {
			case out := <-done:
				results = append(results, out)
			case <-time.After(45 * time.Second):
				t.Fatalf("%s: request did not finish", label)
			}
		}
		summary := make([]string, 0, 2)
		for _, out := range results {
			if out.err != nil {
				t.Errorf("%s: %s -> %v", label, out.request.name, out.err)
				continue
			}
			summary = append(summary, fmt.Sprintf("%s:%d", out.request.name, out.status))
			if out.status >= 500 {
				t.Errorf("%s: %s %s %s -> %d: %.300s", label, out.request.name, out.request.method, out.request.path, out.status, out.raw)
			}
		}
		t.Logf("LOCK ORDER %s statuses=%s", label, strings.Join(summary, " "))
	}
	for _, item := range scenarios {
		// 两个方向各用一组新资源：先发出的请求总是先完成并改变状态。
		for n, order := range [][2]int{{0, 1}, {1, 0}} {
			c := item.prepare(n)
			interleave(c, [2]lockOrderRequest{c.a, c.b}[order[0]], [2]lockOrderRequest{c.a, c.b}[order[1]])
		}
	}
}
