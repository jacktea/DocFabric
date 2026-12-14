package core

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/coreapi"
	"github.com/oapi-codegen/nullable"
)

const (
	defaultApiTryItTimeout       = 15 * time.Second
	maxApiTryItTimeout           = 30 * time.Second
	maxApiTryItRequestBodyBytes  = 1 << 20   // 1 MiB
	maxApiTryItResponseBodyBytes = 512 << 10 // 512 KiB
	maxApiTryItHeaders           = 50
	maxApiTryItResponseHeaders   = 200
	apiTryItUserAgent            = "DocFabric-Admin-TryIt/1.0"
)

// ApiTryItConfig configures the authenticated admin API Try-It proxy (ADR-075).
// Loopback and private address spaces stay blocked unless explicitly enabled.
type ApiTryItConfig struct {
	AllowLoopback bool
	AllowPrivate  bool
	Timeout       time.Duration
}

// WithApiTryIt attaches the admin Try-It proxy policy.
func (a *API) WithApiTryIt(cfg ApiTryItConfig) *API {
	if cfg.Timeout <= 0 {
		cfg.Timeout = defaultApiTryItTimeout
	}
	if cfg.Timeout > maxApiTryItTimeout {
		cfg.Timeout = maxApiTryItTimeout
	}
	a.apiTryIt = cfg
	return a
}

// WithApiTryItHTTPClient overrides the HTTP client used for Try-It proxy
// requests (testing only). Production callers use the default SSRF-safe client.
func (a *API) WithApiTryItHTTPClient(client *http.Client) *API {
	a.apiTryItHTTPClient = client
	return a
}

func (a *API) apiTryItClient() *http.Client {
	if a.apiTryItHTTPClient != nil {
		return a.apiTryItHTTPClient
	}
	timeout := a.apiTryIt.Timeout
	if timeout <= 0 {
		timeout = defaultApiTryItTimeout
	}
	if timeout > maxApiTryItTimeout {
		timeout = maxApiTryItTimeout
	}
	return newSSRFSafeHTTPClient(a.apiTryIt.AllowLoopback, a.apiTryIt.AllowPrivate, timeout)
}

func (p *projectResponse) VisitExecuteApiDefinitionTryItResponse(w http.ResponseWriter) error {
	return p.write(w)
}

type parsedTryItRequest struct {
	method  string
	rawURL  string
	headers []coreapi.ApiTryItHeader
	body    *string
}

var forbiddenTryItHeaders = map[string]bool{
	"host":                true,
	"content-length":      true,
	"connection":          true,
	"keep-alive":          true,
	"proxy-authenticate":  true,
	"proxy-authorization": true,
	"te":                  true,
	"trailer":             true,
	"transfer-encoding":   true,
	"upgrade":             true,
	"forwarded":           true,
	"x-forwarded-for":     true,
	"x-forwarded-host":    true,
	"x-forwarded-proto":   true,
	"x-real-ip":           true,
}

func isHTTPTokenChar(b byte) bool {
	if (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9') {
		return true
	}
	switch b {
	case '!', '#', '$', '%', '&', '\'', '*', '+', '-', '.', '^', '_', '`', '|', '~':
		return true
	default:
		return false
	}
}

func isValidHeaderName(name string) bool {
	if name == "" || len(name) > 128 {
		return false
	}
	for i := 0; i < len(name); i++ {
		if !isHTTPTokenChar(name[i]) {
			return false
		}
	}
	return true
}

func isValidHeaderValue(value string) bool {
	if len(value) > 4096 || !utf8.ValidString(value) {
		return false
	}
	for _, r := range value {
		if r == '\r' || r == '\n' || r == 0 || (r < 0x20 && r != '\t') || r == 0x7f {
			return false
		}
	}
	return true
}

func parseTryItRequest(body map[string]json.RawMessage) (parsedTryItRequest, *projectResponse) {
	var out parsedTryItRequest
	for key := range body {
		switch key {
		case "method", "url", "headers", "body":
		default:
			return out, invalid("")
		}
	}
	rawMethod, ok := body["method"]
	if !ok || string(rawMethod) == "null" || json.Unmarshal(rawMethod, &out.method) != nil {
		return out, invalid("/method")
	}
	switch out.method {
	case "GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS":
	default:
		return out, invalid("/method")
	}
	rawURL, ok := body["url"]
	if !ok || string(rawURL) == "null" || json.Unmarshal(rawURL, &out.rawURL) != nil {
		return out, invalid("/url")
	}
	out.rawURL = strings.TrimSpace(out.rawURL)
	if out.rawURL == "" || len(out.rawURL) > 2048 {
		return out, invalid("/url")
	}
	if rawHeaders, exists := body["headers"]; exists && string(rawHeaders) != "null" {
		var hdrs []coreapi.ApiTryItHeader
		if json.Unmarshal(rawHeaders, &hdrs) != nil || len(hdrs) > maxApiTryItHeaders {
			return out, invalid("/headers")
		}
		for _, h := range hdrs {
			if !isValidHeaderName(h.Name) || !isValidHeaderValue(h.Value) {
				return out, invalid("/headers")
			}
			if forbiddenTryItHeaders[strings.ToLower(h.Name)] {
				return out, invalid("/headers")
			}
		}
		out.headers = hdrs
	}
	if rawBody, exists := body["body"]; exists && string(rawBody) != "null" {
		var text string
		if json.Unmarshal(rawBody, &text) != nil || len(text) > maxApiTryItRequestBodyBytes {
			return out, invalid("/body")
		}
		if (out.method == "GET" || out.method == "HEAD") && text != "" {
			return out, invalid("/body")
		}
		out.body = &text
	}
	return out, nil
}

// validateTryItURL validates the target URL format (rejecting malformed URLs
// as invalid("/url")) and checks SSRF policy (returning ai.ErrSSRFBlocked when
// blocked by host/IP rules).
func validateTryItURL(rawURL string, allowLoopback, allowPrivate bool) (*url.URL, error) {
	parsed, err := ai.ValidateWebhookTargetURL(rawURL, true)
	if err != nil {
		if errors.Is(err, ai.ErrSSRFBlocked) {
			return nil, ai.ErrSSRFBlocked
		}
		return nil, err
	}
	host := parsed.Hostname()
	if ai.IsForbiddenMetadataHost(host) {
		return nil, ai.ErrSSRFBlocked
	}
	if ai.IsLoopbackHostname(host) && !allowLoopback {
		return nil, ai.ErrSSRFBlocked
	}
	if ip, ipErr := netip.ParseAddr(host); ipErr == nil {
		if err := ai.ValidateResolvedIP(ip, allowLoopback, allowPrivate); err != nil {
			return nil, ai.ErrSSRFBlocked
		}
	}
	return parsed, nil
}

// ExecuteApiDefinitionTryIt implements StrictServerInterface for skeleton probes
// when no database pool is attached; running servers execute through ProjectHandler.
func (a *API) ExecuteApiDefinitionTryIt(ctx context.Context, r coreapi.ExecuteApiDefinitionTryItRequestObject) (coreapi.ExecuteApiDefinitionTryItResponseObject, error) {
	if a.db == nil {
		return nil, ErrNotImplemented
	}
	wire, ok := ctx.Value(projectWireKey{}).(*projectWire)
	if !ok {
		return nil, errors.New("project transport context missing")
	}
	if len(wire.request.URL.Query()) > 0 {
		return problem("MALFORMED_REQUEST"), nil
	}
	if !idPattern.MatchString(r.ApiDefinitionId) {
		return invalid("/apiDefinitionId"), nil
	}

	// Phase 1: short read transaction for principal, CSRF, project read permission,
	// revision existence, and input shape validation. Roll back before dialing.
	tx, err := a.db.Begin(ctx)
	if err != nil {
		return nil, err
	}
	auth, reject, err := readRequestPrincipal(ctx, tx, wire.request, false)
	if reject != nil || err != nil {
		_ = tx.Rollback(ctx)
		return reject, err
	}
	if auth.Method != "bearer" {
		if rej := a.csrfReject(wire.request); rej != nil {
			_ = tx.Rollback(ctx)
			return rej, nil
		}
	}
	if auth.MustChangePassword {
		_ = tx.Rollback(ctx)
		return problem("PASSWORD_CHANGE_REQUIRED"), nil
	}
	if reject := readOnlyBearerWriteReject(auth, wire.request.Method); reject != nil {
		_ = tx.Rollback(ctx)
		return reject, nil
	}

	var projectID string
	err = tx.QueryRow(ctx, `SELECT project_id FROM api_definitions WHERE id=$1 AND deleted_at IS NULL`, r.ApiDefinitionId).Scan(&projectID)
	if errors.Is(err, pgx.ErrNoRows) {
		_ = tx.Rollback(ctx)
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		_ = tx.Rollback(ctx)
		return nil, err
	}

	s := &projectSession{
		ctx:       ctx,
		tx:        tx,
		principal: auth.UserID,
		auth:      auth,
		wire:      wire,
		api:       a,
	}
	p, _, reject, err := s.loadProject(projectID, false)
	if reject != nil || err != nil {
		_ = tx.Rollback(ctx)
		return reject, err
	}
	if !apiDefinitionAction(string(p.Authorization.Role), "read") {
		_ = tx.Rollback(ctx)
		return problem("FORBIDDEN"), nil
	}
	if r.Revision < 1 || r.Revision > 9007199254740991 {
		_ = tx.Rollback(ctx)
		return invalid("/revision"), nil
	}
	var revExists int
	err = tx.QueryRow(ctx, `SELECT 1 FROM api_definition_revisions WHERE api_definition_id=$1 AND revision_no=$2`, r.ApiDefinitionId, r.Revision).Scan(&revExists)
	if errors.Is(err, pgx.ErrNoRows) {
		_ = tx.Rollback(ctx)
		return problem("NOT_FOUND"), nil
	}
	if err != nil {
		_ = tx.Rollback(ctx)
		return nil, err
	}

	parsedReq, rej := parseTryItRequest(wire.body)
	_ = tx.Rollback(ctx)
	if rej != nil {
		return rej, nil
	}

	targetURL, urlErr := validateTryItURL(parsedReq.rawURL, a.apiTryIt.AllowLoopback, a.apiTryIt.AllowPrivate)
	if urlErr != nil && !errors.Is(urlErr, ai.ErrSSRFBlocked) {
		return invalid("/url"), nil
	}

	now := time.Now().UTC()
	baseResult := func() coreapi.ApiTryItResult {
		return coreapi.ApiTryItResult{
			ApiDefinitionId: coreapi.Id(r.ApiDefinitionId),
			Revision:        r.Revision,
			Ok:              false,
			Method:          coreapi.ApiTryItMethod(parsedReq.method),
			RequestUrl:      parsedReq.rawURL,
			Status:          nullable.NewNullNullable[int](),
			StatusText:      nullable.NewNullNullable[string](),
			Headers:         []coreapi.ApiTryItHeader{},
			Body:            nullable.NewNullNullable[string](),
			BodyTruncated:   false,
			LatencyMs:       0,
			DiagnosticCode:  nullable.NewNullNullable[coreapi.ApiTryItResultDiagnosticCode](),
			ErrorMessage:    nullable.NewNullNullable[string](),
			ExecutedAt:      now,
		}
	}

	if errors.Is(urlErr, ai.ErrSSRFBlocked) {
		res := baseResult()
		res.DiagnosticCode = nullable.NewNullableWithValue(coreapi.SSRFBLOCKED)
		res.ErrorMessage = nullable.NewNullableWithValue("目标地址被服务端 SSRF 安全策略拦截（禁止访问回环、私网或元数据地址）")
		return &projectResponse{status: http.StatusOK, body: res}, nil
	}

	timeout := a.apiTryIt.Timeout
	if timeout <= 0 {
		timeout = defaultApiTryItTimeout
	}
	if timeout > maxApiTryItTimeout {
		timeout = maxApiTryItTimeout
	}
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	var bodyReader io.Reader
	if parsedReq.body != nil && *parsedReq.body != "" {
		bodyReader = strings.NewReader(*parsedReq.body)
	}
	upstreamReq, err := http.NewRequestWithContext(reqCtx, parsedReq.method, targetURL.String(), bodyReader)
	if err != nil {
		return invalid("/url"), nil
	}
	hasUA := false
	for _, h := range parsedReq.headers {
		if strings.EqualFold(h.Name, "User-Agent") {
			hasUA = true
		}
		upstreamReq.Header.Add(h.Name, h.Value)
	}
	if !hasUA {
		upstreamReq.Header.Set("User-Agent", apiTryItUserAgent)
	}

	started := time.Now()
	resp, err := a.apiTryItClient().Do(upstreamReq)
	latencyMs := max(int(time.Since(started).Milliseconds()), 0)

	if err != nil {
		res := baseResult()
		res.LatencyMs = latencyMs
		switch {
		case errors.Is(err, ai.ErrSSRFBlocked):
			res.DiagnosticCode = nullable.NewNullableWithValue(coreapi.SSRFBLOCKED)
			res.ErrorMessage = nullable.NewNullableWithValue("目标地址解析 IP 被服务端 SSRF 安全策略拦截")
		case errors.Is(err, ai.ErrRedirectRejected):
			res.DiagnosticCode = nullable.NewNullableWithValue(coreapi.REDIRECTREJECTED)
			res.ErrorMessage = nullable.NewNullableWithValue("目标服务返回重定向，代理策略禁止自动跟随跨源重定向")
		case errors.Is(err, context.DeadlineExceeded) || os.IsTimeout(err) || isNetTimeout(err):
			res.DiagnosticCode = nullable.NewNullableWithValue(coreapi.TIMEOUT)
			res.ErrorMessage = nullable.NewNullableWithValue("请求上游服务超时")
		default:
			res.DiagnosticCode = nullable.NewNullableWithValue(coreapi.UPSTREAMUNREACHABLE)
			res.ErrorMessage = nullable.NewNullableWithValue(clampTryItRunes(err.Error(), 500))
		}
		return &projectResponse{status: http.StatusOK, body: res}, nil
	}
	defer resp.Body.Close()

	rawRespBody, readErr := io.ReadAll(io.LimitReader(resp.Body, maxApiTryItResponseBodyBytes+1))
	if readErr != nil {
		res := baseResult()
		res.LatencyMs = latencyMs
		if errors.Is(readErr, context.DeadlineExceeded) || os.IsTimeout(readErr) || isNetTimeout(readErr) {
			res.DiagnosticCode = nullable.NewNullableWithValue(coreapi.TIMEOUT)
			res.ErrorMessage = nullable.NewNullableWithValue("读取上游响应超时")
		} else {
			res.DiagnosticCode = nullable.NewNullableWithValue(coreapi.UPSTREAMUNREACHABLE)
			res.ErrorMessage = nullable.NewNullableWithValue(clampTryItRunes(readErr.Error(), 500))
		}
		return &projectResponse{status: http.StatusOK, body: res}, nil
	}

	truncated := false
	if len(rawRespBody) > maxApiTryItResponseBodyBytes {
		rawRespBody = rawRespBody[:maxApiTryItResponseBodyBytes]
		truncated = true
	}

	respHeaders := make([]coreapi.ApiTryItHeader, 0, len(resp.Header))
	headerNames := make([]string, 0, len(resp.Header))
	for name := range resp.Header {
		headerNames = append(headerNames, name)
	}
	sort.Strings(headerNames)
	for _, name := range headerNames {
		for _, val := range resp.Header.Values(name) {
			if len(respHeaders) >= maxApiTryItResponseHeaders {
				break
			}
			respHeaders = append(respHeaders, coreapi.ApiTryItHeader{
				Name:  clampTryItRunes(name, 128),
				Value: clampTryItRunes(strings.ToValidUTF8(val, "\uFFFD"), 4096),
			})
		}
		if len(respHeaders) >= maxApiTryItResponseHeaders {
			break
		}
	}

	bodyText := strings.ToValidUTF8(string(rawRespBody), "\uFFFD")
	res := baseResult()
	res.Ok = true
	res.LatencyMs = latencyMs
	res.Status = nullable.NewNullableWithValue(resp.StatusCode)
	if resp.Status != "" {
		res.StatusText = nullable.NewNullableWithValue(clampTryItRunes(resp.Status, 128))
	}
	res.Headers = respHeaders
	res.Body = nullable.NewNullableWithValue(bodyText)
	res.BodyTruncated = truncated
	return &projectResponse{status: http.StatusOK, body: res}, nil
}

func isNetTimeout(err error) bool {
	var netErr net.Error
	return errors.As(err, &netErr) && netErr.Timeout()
}

func clampTryItRunes(s string, maxRunes int) string {
	if maxRunes <= 0 || utf8.RuneCountInString(s) <= maxRunes {
		return s
	}
	runes := []rune(s)
	return string(runes[:maxRunes])
}
