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
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jacktea/DocFabric/backend/internal/core"
)

// P8 独立评审回归：凡是写「权限派生表」的事务（组织/项目/团队成员、空间/文档/
// 团队授权、空间与文档的 permission_mode）或直接 UPDATE organizations 的事务，
// 都会经触发器对 organizations 行取排他锁。P8-T010 把组织行锁从 FOR UPDATE 放宽成
// FOR SHARE 后，两个各持 FOR SHARE 的并发写入会在触发器处互等（40P01 -> 500）。
// P8-T026 只修了组织成员一处；这里对每一类写入入口分别并发，再做一次全混合并发，
// 断言没有任何请求以 5xx 结束、单独并发时重取前置条件后全部成功。
func TestConcurrentAclMutationsIntegration(t *testing.T) {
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

	const slots = 16 // 0..7 供各场景单独并发，8..15 供全混合并发
	seed := strings.Builder{}
	seed.WriteString(`INSERT INTO organizations(id,name) VALUES('cao','ACL Concurrency Org');
INSERT INTO users(id,display_name) VALUES('caoadmin','ACL Concurrency Admin');
INSERT INTO organization_memberships VALUES('cao','caoadmin','administrator');
INSERT INTO projects(id,organization_id,name,default_locale,metadata_version) VALUES('cap','cao','ACL Project','en','cam1'),('cap2','cao','ACL Project Two','en','cam2');
INSERT INTO project_memberships VALUES('cap','caoadmin','administrator'),('cap2','caoadmin','administrator');`)
	for k := 0; k < slots; k++ {
		// 奇数槽位的回收站空间放在第二个项目。彻底删除与清空回收站先锁项目行，
		// 同项目内会被项目行串行化，只有跨项目并发才暴露组织行上的锁升级。
		trashProject := "cap"
		if k%2 == 1 {
			trashProject = "cap2"
		}
		seed.WriteString(fmt.Sprintf(`
INSERT INTO users(id,display_name) VALUES('caou%02d','ACL User %02d');
INSERT INTO organization_memberships VALUES('cao','caou%02d','viewer');
INSERT INTO project_memberships VALUES('cap','caou%02d','viewer'),('cap2','caou%02d','viewer');
INSERT INTO spaces(id,project_id,name,permission_mode) VALUES('caos%02d','cap','ACL Space %02d','restricted');
INSERT INTO spaces(id,project_id,name) VALUES('catp%02d','%s','ACL Purge Space %02d'),('cate%02d','%s','ACL Empty Space %02d');
INSERT INTO teams(id,organization_id,name,metadata_version) VALUES('caot%02d','cao','ACL Team %02d','cat%02d');
INSERT INTO team_memberships VALUES('caot%02d','cao','caou%02d');`, k, k, k, k, k, k, k, k, trashProject, k, k, trashProject, k, k, k, k, k, k))
	}
	exec(seed.String())

	adminToken := strings.Repeat("caoadmin", 24)
	sum := sha256.Sum256([]byte(adminToken))
	exec("INSERT INTO identity_credentials(token_hash,user_id,expires_at) VALUES($1,$2,clock_timestamp()+interval '1 day')", hex.EncodeToString(sum[:]), "caoadmin")
	server := httptest.NewServer(NewRouter(pool, core.New(pool)))
	defer server.Close()
	client := &http.Client{Timeout: 60 * time.Second}

	type reply struct {
		status int
		body   map[string]any
		raw    string
		etag   string
	}
	// call 不在测试 goroutine 里 Fatal：并发调用方自行记录失败。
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
	// mustCall 只在测试主 goroutine 的准备阶段使用。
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
	kdoc := func(id, text string) map[string]any {
		return map[string]any{"schema": "kdoc", "version": 1, "type": "document", "content": []any{
			map[string]any{"type": "paragraph", "id": id, "content": []any{map[string]any{"type": "text", "text": text}}},
		}}
	}

	// 每个槽位一篇 custom 文档（文档授权/模式场景），以及两篇分属不同空间的
	// 回收站文档（彻底删除、清空回收站各一，避免全混合时互相清掉对方的目标），
	// 都走真实接口创建，保证变体与树节点齐全。回收站文档各带一条文档授权：
	// 彻底删除只有真的删掉授权行才会触发权限代数触发器，否则删 0 行不触发。
	customDocs, purgeDocs, emptyDocs := make([]string, slots), make([]string, slots), make([]string, slots)
	for k := 0; k < slots; k++ {
		for _, target := range []struct {
			space  string
			title  string
			record *string
			trash  bool
		}{
			{fmt.Sprintf("caos%02d", k), fmt.Sprintf("ACL Custom Doc %02d", k), &customDocs[k], false},
			{fmt.Sprintf("catp%02d", k), fmt.Sprintf("ACL Purge Doc %02d", k), &purgeDocs[k], true},
			{fmt.Sprintf("cate%02d", k), fmt.Sprintf("ACL Empty Doc %02d", k), &emptyDocs[k], true},
		} {
			payload, _ := json.Marshal(map[string]any{
				"locale": "en", "title": target.title, "audience": "Public", "body": kdoc(fmt.Sprintf("acl-p-%s", target.space), target.title),
			})
			created := mustCall("POST", "/spaces/"+target.space+"/documents", string(payload), map[string]string{
				"Idempotency-Key": fmt.Sprintf("acl-conc-create-%s-00000000", target.space),
			}, 201, "create document "+target.space)
			*target.record = created.body["documentId"].(string)
			if target.trash {
				exec("UPDATE documents SET permission_mode='custom' WHERE id=$1", *target.record)
				exec("INSERT INTO document_role_grants(document_id,user_id,role) VALUES($1,$2,'viewer')", *target.record, fmt.Sprintf("caou%02d", k))
				current := mustCall("GET", "/documents/"+*target.record, "", nil, 200, "get document")
				mustCall("DELETE", "/documents/"+*target.record, "{}", map[string]string{"If-Match": current.etag}, 200, "delete document")
			}
		}
		exec("UPDATE documents SET permission_mode='custom' WHERE id=$1", customDocs[k])
	}

	type aclCall struct {
		name, method, path, body, idem string
		want                           int
		// preconditions 取最新 If-Match。权限类 ETag 绑定组织权限代数，写事务
		// 串行后其他请求会拿到 412，必须重取后再试。
		preconditions func(c aclCall) (map[string]string, error)
	}
	permissionsPreconditions := func(c aclCall) (map[string]string, error) {
		r, e := call("GET", c.path, "", nil)
		if e != nil {
			return nil, e
		}
		if r.status != 200 {
			return nil, fmt.Errorf("GET %s -> %d %s", c.path, r.status, r.raw)
		}
		return map[string]string{"If-Match": r.etag}, nil
	}
	etagOf := func(path string) func(c aclCall) (map[string]string, error) {
		return func(c aclCall) (map[string]string, error) {
			r, e := call("GET", path, "", nil)
			if e != nil {
				return nil, e
			}
			if r.status != 200 {
				return nil, fmt.Errorf("GET %s -> %d %s", path, r.status, r.raw)
			}
			return map[string]string{"If-Match": r.etag}, nil
		}
	}
	grant := func(query, body string) aclCall {
		return aclCall{method: "PUT", path: "/projects/cap/permissions" + query, body: body, want: 200, preconditions: permissionsPreconditions}
	}
	type scenario struct {
		name  string
		build func(k int) aclCall
	}
	scenarios := []scenario{
		{"createProject", func(k int) aclCall {
			return aclCall{"createProject", "POST", "/projects", fmt.Sprintf(`{"organizationId":"cao","name":"ACL Project %02d","defaultLocale":"en"}`, k), fmt.Sprintf("acl-conc-project-%02d-0000000000", k), 201, nil}
		}},
		{"spaceUserGrant", func(k int) aclCall {
			c := grant(fmt.Sprintf("?spaceId=caos%02d", k), fmt.Sprintf(`{"userId":"caou%02d","role":"editor"}`, k))
			c.name = "spaceUserGrant"
			return c
		}},
		{"documentUserGrant", func(k int) aclCall {
			c := grant("?documentId="+customDocs[k], fmt.Sprintf(`{"userId":"caou%02d","role":"editor"}`, k))
			c.name = "documentUserGrant"
			return c
		}},
		{"projectUserGrant", func(k int) aclCall {
			c := grant("", fmt.Sprintf(`{"userId":"caou%02d","role":"editor"}`, k))
			c.name = "projectUserGrant"
			return c
		}},
		{"spaceTeamGrant", func(k int) aclCall {
			c := grant(fmt.Sprintf("?spaceId=caos%02d", k), fmt.Sprintf(`{"teamId":"caot%02d","role":"viewer"}`, k))
			c.name = "spaceTeamGrant"
			return c
		}},
		{"projectTeamGrant", func(k int) aclCall {
			c := grant("", fmt.Sprintf(`{"teamId":"caot%02d","role":"viewer"}`, k))
			c.name = "projectTeamGrant"
			return c
		}},
		{"spaceMode", func(k int) aclCall {
			c := grant(fmt.Sprintf("?spaceId=caos%02d", k), `{"mode":"inherit"}`)
			c.name = "spaceMode"
			return c
		}},
		{"documentMode", func(k int) aclCall {
			c := grant("?documentId="+customDocs[k], `{"mode":"inherit"}`)
			c.name = "documentMode"
			return c
		}},
		{"createTeam", func(k int) aclCall {
			return aclCall{"createTeam", "POST", "/organizations/cao/teams", fmt.Sprintf(`{"name":"ACL New Team %02d","memberIds":["caou%02d"]}`, k, k), fmt.Sprintf("acl-conc-team-%02d-00000000000", k), 201, nil}
		}},
		{"replaceTeamMembers", func(k int) aclCall {
			return aclCall{"replaceTeamMembers", "PUT", fmt.Sprintf("/teams/caot%02d/members", k), fmt.Sprintf(`{"userIds":["caou%02d","caoadmin"]}`, k), "", 200, etagOf(fmt.Sprintf("/teams/caot%02d", k))}
		}},
		{"createOrganizationMember", func(k int) aclCall {
			body := fmt.Sprintf(`{"email":"acl-member-%02d@example.com","displayName":"ACL Member %02d","initialPassword":"P8Review-Concurrent-Pass!","role":"viewer"}`, k, k)
			return aclCall{"createOrganizationMember", "POST", "/organizations/cao/members", body, fmt.Sprintf("acl-conc-member-%02d-0000000000", k), 201, nil}
		}},
		{"updateOrganizationProfile", func(k int) aclCall {
			return aclCall{"updateOrganizationProfile", "PATCH", "/organizations/cao", fmt.Sprintf(`{"description":"ACL Org %02d"}`, k), "", 200, etagOf("/organizations/cao")}
		}},
		{"purgeDocument", func(k int) aclCall {
			return aclCall{"purgeDocument", "DELETE", "/documents/" + purgeDocs[k] + "/purge", `{"confirm":true}`, "", 204, func(c aclCall) (map[string]string, error) {
				r, e := call("GET", fmt.Sprintf("/spaces/catp%02d/trash", k), "", nil)
				if e != nil {
					return nil, e
				}
				if r.status != 200 {
					return nil, fmt.Errorf("GET trash -> %d %s", r.status, r.raw)
				}
				for _, item := range r.body["documents"].([]any) {
					entry := item.(map[string]any)
					if entry["documentId"] == purgeDocs[k] {
						return map[string]string{"If-Match": entry["etag"].(string)}, nil
					}
				}
				return nil, fmt.Errorf("%s not listed in the trash", purgeDocs[k])
			}}
		}},
		{"emptySpaceTrash", func(k int) aclCall {
			return aclCall{"emptySpaceTrash", "POST", fmt.Sprintf("/spaces/cate%02d/trash/empty", k), `{"confirm":true}`, "", 200, nil}
		}},
	}
	// readCall 是与写入并发的只读请求（持 FOR SHARE），不得受写入排队影响。
	readCall := func(k int) aclCall {
		return aclCall{"readPermissions", "GET", fmt.Sprintf("/projects/cap/permissions?spaceId=caos%02d", k), "", "", 200, nil}
	}

	// run 让 calls 同时起跑。strict 为真时每个调用最终必须得到 want；为假时只要求
	// 不出现 5xx 与传输错误（全混合下权限代数被其他写入推进，412 属于预期的乐观并发冲突）。
	run := func(label string, calls []aclCall, strict bool) {
		t.Helper()
		start := make(chan struct{})
		failures := make([]string, len(calls))
		var mu sync.Mutex
		histogram := map[int]int{}
		var wg sync.WaitGroup
		for i := range calls {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				c := calls[i]
				var last reply
				var lastErr error
				<-start
				for attempt := 1; ; attempt++ {
					headers := map[string]string{}
					if c.idem != "" {
						headers["Idempotency-Key"] = c.idem
					}
					if c.preconditions != nil {
						extra, e := c.preconditions(c)
						if e != nil {
							lastErr = e
							break
						}
						for key, value := range extra {
							headers[key] = value
						}
					}
					last, lastErr = call(c.method, c.path, c.body, headers)
					if lastErr != nil || !(last.status == 412 || last.status == 409) || c.preconditions == nil || attempt >= 40 {
						break
					}
				}
				mu.Lock()
				histogram[last.status]++
				mu.Unlock()
				failure := ""
				switch {
				case lastErr != nil:
					failure = fmt.Sprintf("%s -> %v", c.name, lastErr)
				case last.status >= 500:
					failure = fmt.Sprintf("%s %s %s -> %d: %.200s", c.name, c.method, c.path, last.status, last.raw)
				case strict && last.status != c.want:
					failure = fmt.Sprintf("%s %s %s -> want %d, got %d: %.200s", c.name, c.method, c.path, c.want, last.status, last.raw)
				}
				if failure != "" {
					failures[i] = failure
				}
			}(i)
		}
		began := time.Now()
		close(start)
		wg.Wait()
		keys := make([]int, 0, len(histogram))
		for status := range histogram {
			keys = append(keys, status)
		}
		sort.Ints(keys)
		summary := make([]string, 0, len(keys))
		for _, status := range keys {
			summary = append(summary, fmt.Sprintf("%d:%d", status, histogram[status]))
		}
		t.Logf("ACL CONCURRENCY %s n=%d elapsed=%s statuses=%v", label, len(calls), time.Since(began).Round(time.Millisecond), summary)
		for _, failure := range failures {
			if failure != "" {
				t.Errorf("%s: %s", label, failure)
			}
		}
	}

	const workers = 8
	for _, item := range scenarios {
		calls := make([]aclCall, workers)
		for k := range calls {
			calls[k] = item.build(k)
		}
		run(item.name, calls, true)
	}

	// 全混合：14 类写入 × 8 加 8 个并发读，同一组织同时发出。
	var mixed []aclCall
	for _, item := range scenarios {
		for k := workers; k < slots; k++ {
			mixed = append(mixed, item.build(k))
		}
	}
	for k := workers; k < slots; k++ {
		mixed = append(mixed, readCall(k))
	}
	run("mixed", mixed, false)
}
