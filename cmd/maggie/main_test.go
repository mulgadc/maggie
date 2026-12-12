package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"testing/fstest"
	"time"

	"github.com/mulgadc/maggie/internal/beads"
)

// As in internal/beads, the stub bd is this test binary re-execed: TestMain
// intercepts before any test runs and replays canned stdout for the argv it got.
const (
	stubEnv     = "MAGGIE_BD_STUB"
	stubArgvEnv = "MAGGIE_BD_STUB_ARGV"
	stubOutEnv  = "MAGGIE_BD_STUB_STDOUT"
)

func TestMain(m *testing.M) {
	if os.Getenv(stubEnv) == "" {
		os.Exit(m.Run())
	}
	if f := os.Getenv(stubArgvEnv); f != "" {
		b, err := json.Marshal(os.Args[1:])
		if err == nil {
			err = os.WriteFile(f, b, 0o600)
		}
		if err != nil {
			fmt.Fprintln(os.Stderr, "stub:", err)
			os.Exit(1)
		}
	}
	// failshow lets the mutation land and fails only the refresh that follows it.
	if os.Getenv(stubEnv) == "fail" ||
		(os.Getenv(stubEnv) == "failshow" && len(os.Args) > 1 && os.Args[1] == "show") {
		fmt.Fprint(os.Stderr, "bd: boom")
		os.Exit(3)
	}
	fmt.Print(os.Getenv(stubOutEnv))
	os.Exit(0)
}

// newServer starts routes() over a stub bd and returns the client, the base URL
// and the path the stub records argv into.
func newServer(t *testing.T, mode string, actors []string) (*http.Client, string, string) {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}
	argv := filepath.Join(t.TempDir(), "argv.json")
	t.Setenv(stubEnv, mode)
	t.Setenv(stubArgvEnv, argv)

	bd := beads.New(self, t.TempDir(), 5*time.Second)
	web := fstest.MapFS{
		"index.html":     {Data: []byte("<!doctype html>spa")},
		"assets/app.js":  {Data: []byte("console.log(1)")},
		"favicon.ico":    {Data: []byte("icon")},
		"assets/app.css": {Data: []byte("body{}")},
	}
	srv := httptest.NewServer(routes(bd, actors, web))
	t.Cleanup(srv.Close)
	return srv.Client(), srv.URL, argv
}

func readArgv(t *testing.T, path string) []string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read argv: %v", err)
	}
	var got []string
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatalf("unmarshal argv %q: %v", b, err)
	}
	return got
}

func post(t *testing.T, c *http.Client, url, body string) *http.Response {
	t.Helper()
	resp, err := c.Post(url, "application/json", strings.NewReader(body))
	if err != nil {
		t.Fatalf("post %s: %v", url, err)
	}
	t.Cleanup(func() { _ = resp.Body.Close() })
	return resp
}

func get(t *testing.T, c *http.Client, url string) *http.Response {
	t.Helper()
	resp, err := c.Get(url)
	if err != nil {
		t.Fatalf("get %s: %v", url, err)
	}
	t.Cleanup(func() { _ = resp.Body.Close() })
	return resp
}

func body(t *testing.T, resp *http.Response) string {
	t.Helper()
	b, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read body: %v", err)
	}
	return string(b)
}

func TestSplitActors(t *testing.T) {
	tests := []struct {
		name string
		in   string
		want []string
	}{
		{"empty", "", []string{}},
		{"only separators", ",,,", []string{}},
		{"single", "ana", []string{"ana"}},
		{"trims surrounding space", " ana , bo ", []string{"ana", "bo"}},
		{"drops blank entries", "ana,,bo,", []string{"ana", "bo"}},
		{"newlines are trimmed too", "ana,\n bo\t", []string{"ana", "bo"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := splitActors(tt.in)
			if got == nil {
				t.Fatal("splitActors returned nil; /api/actors would encode null")
			}
			if !slices.Equal(got, tt.want) {
				t.Errorf("splitActors(%q) = %q, want %q", tt.in, got, tt.want)
			}
		})
	}
}

// An unset MAGGIE_ACTORS must still produce [], since the UI types the response
// as string[] and would throw on null.
func TestActorsEndpointEncodesEmptyArray(t *testing.T) {
	c, url, _ := newServer(t, "1", splitActors(""))
	resp := get(t, c, url+"/api/actors")
	if got := strings.TrimSpace(body(t, resp)); got != "[]" {
		t.Errorf("body = %s, want []", got)
	}
}

func TestActorsEndpointReturnsRoster(t *testing.T) {
	c, url, _ := newServer(t, "1", []string{"ana", "bo"})
	resp := get(t, c, url+"/api/actors")
	var got []string
	if err := json.NewDecoder(resp.Body).Decode(&got); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if !slices.Equal(got, []string{"ana", "bo"}) {
		t.Errorf("actors = %q, want [ana bo]", got)
	}
}

func TestParseList(t *testing.T) {
	tests := []struct {
		name  string
		query string
		want  beads.ListOpts
	}{
		{"empty", "", beads.ListOpts{}},
		{"all", "all=true", beads.ListOpts{All: true}},
		{"all only honours the literal true", "all=1", beads.ListOpts{}},
		{"status", "status=in_progress", beads.ListOpts{Status: "in_progress"}},
		{"custom status survives validation", "status=review", beads.ListOpts{Status: "review"}},
		{"well-formed unknown status is forwarded for bd to validate", "status=wontfix", beads.ListOpts{Status: "wontfix"}},
		{"malformed status is dropped", "status=Review", beads.ListOpts{}},
		{"priority", "priority=3", beads.ListOpts{Priority: "3"}},
		{"out of range priority is dropped", "priority=9", beads.ListOpts{}},
		{"limit", "limit=42", beads.ListOpts{Limit: 42}},
		{"zero limit is dropped", "limit=0", beads.ListOpts{}},
		{"negative limit is dropped", "limit=-5", beads.ListOpts{}},
		{"oversized limit is dropped", "limit=100001", beads.ListOpts{}},
		{"limit at the cap is kept", "limit=100000", beads.ListOpts{Limit: 100000}},
		{"non-numeric limit is dropped", "limit=abc", beads.ListOpts{}},
		{
			"injection attempt in status is dropped, not forwarded",
			"status=open;rm+-rf+/",
			beads.ListOpts{},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := httptest.NewRequest(http.MethodGet, "/api/issues?"+tt.query, nil)
			if got := parseList(r); got != tt.want {
				t.Errorf("parseList(%q) = %+v, want %+v", tt.query, got, tt.want)
			}
		})
	}
}

func TestIssuesEndpointForwardsBdJSON(t *testing.T) {
	c, url, argv := newServer(t, "1", nil)
	t.Setenv(stubOutEnv, `{"issues":[]}`)

	resp := get(t, c, url+"/api/issues?status=open&limit=5")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	if got := body(t, resp); got != `{"issues":[]}` {
		t.Errorf("body = %q, want the raw bd JSON", got)
	}
	if ct := resp.Header.Get("Content-Type"); ct != "application/json" {
		t.Errorf("Content-Type = %q, want application/json", ct)
	}
	want := []string{"list", "--json", "--status", "open", "--limit", "5"}
	if got := readArgv(t, argv); !slices.Equal(got, want) {
		t.Errorf("argv = %q, want %q", got, want)
	}
}

func TestIssueEndpointRejectsBadID(t *testing.T) {
	for _, id := range []string{"", "mg 1", "mg/1", "../etc/passwd", strings.Repeat("a", 65)} {
		t.Run(id, func(t *testing.T) {
			c, base, argv := newServer(t, "1", nil)
			resp := get(t, c, base+"/api/issue?id="+url.QueryEscape(id))
			if resp.StatusCode != http.StatusBadRequest {
				t.Errorf("status = %d, want 400", resp.StatusCode)
			}
			if _, err := os.Stat(argv); err == nil {
				t.Error("bd was invoked with an invalid id")
			}
		})
	}
}

// A failing bd is an upstream fault, not the caller's: it must be 502, and the
// stderr must not be echoed to the client.
func TestUpstreamFailureIsBadGateway(t *testing.T) {
	c, url, _ := newServer(t, "fail", nil)
	resp := get(t, c, url+"/api/issues")
	if resp.StatusCode != http.StatusBadGateway {
		t.Errorf("status = %d, want 502", resp.StatusCode)
	}
	if got := body(t, resp); strings.Contains(got, "boom") {
		t.Errorf("body = %q, want bd stderr withheld from the client", got)
	}
}

func TestWritesRejectGET(t *testing.T) {
	for _, p := range []string{"/api/issue/update", "/api/issue/comment", "/api/issue/dep"} {
		t.Run(p, func(t *testing.T) {
			c, url, argv := newServer(t, "1", nil)
			resp := get(t, c, url+p)
			if resp.StatusCode != http.StatusBadRequest {
				t.Errorf("status = %d, want 400", resp.StatusCode)
			}
			if _, err := os.Stat(argv); err == nil {
				t.Error("bd was invoked for a GET write")
			}
		})
	}
}

func TestWritesRejectBadActor(t *testing.T) {
	tests := []struct {
		name string
		body string
	}{
		{"missing actor", `{"id":"mg-1","status":"open"}`},
		{"empty actor", `{"id":"mg-1","actor":"","status":"open"}`},
		{"actor with a space", `{"id":"mg-1","actor":"a n","status":"open"}`},
		{"actor with a shell metachar", `{"id":"mg-1","actor":"a;b","status":"open"}`},
		{"overlong actor", `{"id":"mg-1","actor":"` + strings.Repeat("a", 40) + `"}`},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c, url, argv := newServer(t, "1", nil)
			resp := post(t, c, url+"/api/issue/update", tt.body)
			if resp.StatusCode != http.StatusBadRequest {
				t.Errorf("status = %d, want 400", resp.StatusCode)
			}
			if _, err := os.Stat(argv); err == nil {
				t.Error("bd was invoked without a valid actor")
			}
		})
	}
}

func TestUpdateRejectsInvalidFields(t *testing.T) {
	tests := []struct {
		name string
		body string
	}{
		{"malformed json", `{`},
		{"bad id", `{"id":"mg 1","actor":"ana","status":"open"}`},
		{"bad status", `{"id":"mg-1","actor":"ana","status":"Not A Status"}`},
		{"bad priority", `{"id":"mg-1","actor":"ana","priority":"9"}`},
		{"bad assignee", `{"id":"mg-1","actor":"ana","assignee":"a b"}`},
		{"bad add label", `{"id":"mg-1","actor":"ana","add_labels":["a b"]}`},
		{"bad remove label", `{"id":"mg-1","actor":"ana","remove_labels":["a b"]}`},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c, url, argv := newServer(t, "1", nil)
			resp := post(t, c, url+"/api/issue/update", tt.body)
			if resp.StatusCode != http.StatusBadRequest {
				t.Errorf("status = %d, want 400", resp.StatusCode)
			}
			if _, err := os.Stat(argv); err == nil {
				t.Error("bd was invoked with an invalid field")
			}
		})
	}
}

// An empty assignee is a clear, not an omission, so it must pass validation.
func TestUpdateAcceptsClearedAssignee(t *testing.T) {
	c, url, _ := newServer(t, "1", nil)
	resp := post(t, c, url+"/api/issue/update", `{"id":"mg-1","actor":"ana","assignee":""}`)
	if resp.StatusCode != http.StatusOK {
		t.Errorf("status = %d, want 200", resp.StatusCode)
	}
}

// Status names are configured in bd, so a custom name must reach bd rather than
// being rejected against a list baked into maggie.
func TestUpdateAcceptsCustomStatus(t *testing.T) {
	c, url, _ := newServer(t, "1", nil)
	resp := post(t, c, url+"/api/issue/update", `{"id":"mg-1","actor":"ana","status":"review"}`)
	if resp.StatusCode != http.StatusOK {
		t.Errorf("status = %d, want 200", resp.StatusCode)
	}
}

func TestUpdateFieldsAcceptsBdStatusNames(t *testing.T) {
	for _, s := range []string{"open", "review", "test", "wontfix", "in-progress", "a_b"} {
		t.Run(s, func(t *testing.T) {
			f, err := (updateBody{Status: s}).fields()
			if err != nil {
				t.Fatalf("fields(%q): %v", s, err)
			}
			if f.Status != s {
				t.Errorf("status = %q, want %q forwarded unchanged", f.Status, s)
			}
		})
	}
}

func TestUpdateFieldsRejectsMalformedStatuses(t *testing.T) {
	for _, s := range []string{
		"Review",
		" open",
		"open status",
		"open;rm -rf /",
		"9leading",
		strings.Repeat("a", 65),
	} {
		t.Run(s, func(t *testing.T) {
			if _, err := (updateBody{Status: s}).fields(); err == nil {
				t.Errorf("fields(%q) succeeded, want a validation error", s)
			}
		})
	}
}

// A successful write replies with fresh `bd show` output so the client can
// update its cache without a second round-trip.
func TestUpdateReturnsRefreshedIssue(t *testing.T) {
	c, url, argv := newServer(t, "1", nil)
	t.Setenv(stubOutEnv, `{"id":"mg-1","status":"closed"}`)

	resp := post(t, c, url+"/api/issue/update", `{"id":"mg-1","actor":"ana","status":"closed"}`)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	if got := body(t, resp); got != `{"id":"mg-1","status":"closed"}` {
		t.Errorf("body = %q, want the refreshed issue", got)
	}
	// argv records the last invocation, which is the show that follows the write.
	want := []string{"show", "--id", "mg-1", "--json", "--include-dependents", "--include-comments"}
	if got := readArgv(t, argv); !slices.Equal(got, want) {
		t.Errorf("argv = %q, want the follow-up show %q", got, want)
	}
}

// The write already landed, so a failed refresh must not look like a failed
// write: 204 tells the client to refetch, where 502 would invite a retry that
// applies the change twice.
func TestWriteWithFailedRefreshIsNoContent(t *testing.T) {
	c, url, _ := newServer(t, "failshow", nil)
	resp := post(t, c, url+"/api/issue/update", `{"id":"mg-1","actor":"ana","status":"closed"}`)
	if resp.StatusCode != http.StatusNoContent {
		t.Errorf("status = %d, want 204", resp.StatusCode)
	}
}

func TestCommentRejectsEmptyText(t *testing.T) {
	for _, b := range []string{
		`{"id":"mg-1","actor":"ana","text":""}`,
		`{"id":"mg-1","actor":"ana","text":"   \n\t"}`,
	} {
		c, url, argv := newServer(t, "1", nil)
		resp := post(t, c, url+"/api/issue/comment", b)
		if resp.StatusCode != http.StatusBadRequest {
			t.Errorf("status = %d for %s, want 400", resp.StatusCode, b)
		}
		if _, err := os.Stat(argv); err == nil {
			t.Error("bd was invoked for an empty comment")
		}
	}
}

func TestCommentReachesBd(t *testing.T) {
	c, url, argv := newServer(t, "1", nil)
	resp := post(t, c, url+"/api/issue/comment", `{"id":"mg-1","actor":"ana","text":"hi"}`)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	if _, err := os.Stat(argv); err != nil {
		t.Fatal("bd was never invoked for a valid comment")
	}
}

func TestDepValidation(t *testing.T) {
	tests := []struct {
		name string
		body string
		want int
	}{
		{
			"valid",
			`{"id":"mg-1","actor":"ana","depends_on":"mg-2","type":"blocks"}`,
			http.StatusOK,
		},
		{
			"self dependency",
			`{"id":"mg-1","actor":"ana","depends_on":"mg-1","type":"blocks"}`,
			http.StatusBadRequest,
		},
		{
			"unknown type",
			`{"id":"mg-1","actor":"ana","depends_on":"mg-2","type":"supersedes"}`,
			http.StatusBadRequest,
		},
		{
			"bad depends_on",
			`{"id":"mg-1","actor":"ana","depends_on":"mg 2","type":"blocks"}`,
			http.StatusBadRequest,
		},
		{
			"missing depends_on",
			`{"id":"mg-1","actor":"ana","type":"blocks"}`,
			http.StatusBadRequest,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c, url, _ := newServer(t, "1", nil)
			resp := post(t, c, url+"/api/issue/dep", tt.body)
			if resp.StatusCode != tt.want {
				t.Errorf("status = %d, want %d", resp.StatusCode, tt.want)
			}
		})
	}
}

func TestGraphEndpoint(t *testing.T) {
	c, url, _ := newServer(t, "1", nil)
	t.Setenv(stubOutEnv, `"mg-1" -> "mg-2" [style=dashed]`)

	resp := get(t, c, url+"/api/graph")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	var edges []beads.Edge
	if err := json.NewDecoder(resp.Body).Decode(&edges); err != nil {
		t.Fatalf("decode: %v", err)
	}
	want := []beads.Edge{{From: "mg-1", To: "mg-2", Dashed: true}}
	if !slices.Equal(edges, want) {
		t.Errorf("edges = %+v, want %+v", edges, want)
	}
}

func TestGraphEndpointUpstreamFailure(t *testing.T) {
	c, url, _ := newServer(t, "fail", nil)
	resp := get(t, c, url+"/api/graph")
	if resp.StatusCode != http.StatusBadGateway {
		t.Errorf("status = %d, want 502", resp.StatusCode)
	}
}

func TestReadyEndpoint(t *testing.T) {
	c, url, argv := newServer(t, "1", nil)
	t.Setenv(stubOutEnv, `{"issues":[]}`)
	resp := get(t, c, url+"/api/ready")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	if got := readArgv(t, argv); !slices.Equal(got, []string{"ready", "--json"}) {
		t.Errorf("argv = %q, want [ready --json]", got)
	}
}

// /api/statuses is a raw pass-through: the SPA owns status metadata, so maggie
// must not reshape or cache bd's response.
func TestStatusesEndpointForwardsBdJSON(t *testing.T) {
	c, url, argv := newServer(t, "1", nil)
	const statusJSON = `{"schema_version":1,"built_in_statuses":[{"name":"open","category":"active"}],"custom_statuses":[{"name":"review","category":"active"}]}`
	t.Setenv(stubOutEnv, statusJSON)

	resp := get(t, c, url+"/api/statuses")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	if got := body(t, resp); got != statusJSON {
		t.Errorf("body = %q, want the raw bd JSON", got)
	}
	if ct := resp.Header.Get("Content-Type"); ct != "application/json" {
		t.Errorf("Content-Type = %q, want application/json", ct)
	}
	if got := readArgv(t, argv); !slices.Equal(got, []string{"statuses", "--json"}) {
		t.Errorf("argv = %q, want [statuses --json]", got)
	}
}

func TestStatusesEndpointUpstreamFailure(t *testing.T) {
	c, url, _ := newServer(t, "fail", nil)
	resp := get(t, c, url+"/api/statuses")
	if resp.StatusCode != http.StatusBadGateway {
		t.Errorf("status = %d, want 502", resp.StatusCode)
	}
}

func TestSPAHandler(t *testing.T) {
	web := fstest.MapFS{
		"index.html":    {Data: []byte("<!doctype html>spa")},
		"assets/app.js": {Data: []byte("console.log(1)")},
	}
	srv := httptest.NewServer(spaHandler(web))
	t.Cleanup(srv.Close)

	tests := []struct {
		name string
		path string
		want string
	}{
		{"root serves index", "/", "<!doctype html>spa"},
		{"real asset is served", "/assets/app.js", "console.log(1)"},
		{"client route falls back to index", "/board", "<!doctype html>spa"},
		{"nested client route falls back", "/issue/mg-1", "<!doctype html>spa"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			resp := get(t, srv.Client(), srv.URL+tt.path)
			if resp.StatusCode != http.StatusOK {
				t.Fatalf("status = %d, want 200", resp.StatusCode)
			}
			if got := body(t, resp); got != tt.want {
				t.Errorf("body = %q, want %q", got, tt.want)
			}
		})
	}
}

// A missing file that looks like an asset must 404 rather than silently serving
// index.html, or a broken bundle reference would surface as a parse error.
func TestSPAHandlerMissingAssetIs404(t *testing.T) {
	web := fstest.MapFS{"index.html": {Data: []byte("spa")}}
	srv := httptest.NewServer(spaHandler(web))
	t.Cleanup(srv.Close)

	resp := get(t, srv.Client(), srv.URL+"/assets/missing.js")
	if resp.StatusCode != http.StatusNotFound {
		t.Errorf("status = %d, want 404", resp.StatusCode)
	}
	// A cached 404 would outlive the deploy that fixes the missing file.
	if cc := resp.Header.Get("Cache-Control"); cc != "" {
		t.Errorf("Cache-Control on a 404 = %q, want none", cc)
	}
}

// Hashed asset names address one build and can be cached forever; index.html
// points at those names, so it must be revalidated on every load.
func TestSPAHandlerCacheControl(t *testing.T) {
	web := fstest.MapFS{
		"index.html":    {Data: []byte("spa")},
		"assets/app.js": {Data: []byte("console.log(1)")},
		"favicon.ico":   {Data: []byte("icon")},
	}
	srv := httptest.NewServer(spaHandler(web))
	t.Cleanup(srv.Close)

	tests := []struct {
		name string
		path string
		want string
	}{
		{"hashed asset is immutable", "/assets/app.js", "public, max-age=31536000, immutable"},
		{"index revalidates", "/", "no-cache"},
		{"client route revalidates", "/board", "no-cache"},
		{"unhashed root file revalidates", "/favicon.ico", "no-cache"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			resp := get(t, srv.Client(), srv.URL+tt.path)
			if got := resp.Header.Get("Cache-Control"); got != tt.want {
				t.Errorf("Cache-Control = %q, want %q", got, tt.want)
			}
		})
	}
}

func TestSetupLogging(t *testing.T) {
	// SetDefault is process-wide, so restore whatever the suite started with.
	original := slog.Default()
	t.Cleanup(func() { slog.SetDefault(original) })

	tests := []struct {
		name    string
		level   string
		wantErr bool
	}{
		{"lowercase", "debug", false},
		{"uppercase", "WARN", false},
		{"offset", "info+2", false},
		{"nonsense is rejected", "chatty", true},
		{"empty is rejected", "", true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := setupLogging(io.Discard, tt.level)
			if (err != nil) != tt.wantErr {
				t.Fatalf("setupLogging(%q) error = %v, wantErr %v", tt.level, err, tt.wantErr)
			}
		})
	}
}

// The other mulga services log JSON; slog's default text handler would break a
// shipper that parses maggie's output alongside theirs.
func TestSetupLoggingEmitsJSONAtTheChosenLevel(t *testing.T) {
	original := slog.Default()
	t.Cleanup(func() { slog.SetDefault(original) })

	var out strings.Builder
	if err := setupLogging(&out, "warn"); err != nil {
		t.Fatalf("setupLogging: %v", err)
	}
	slog.Info("dropped below the threshold")
	slog.Warn("kept", "addr", ":8088")

	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 1 {
		t.Fatalf("got %d lines, want 1 — the level was not applied:\n%s", len(lines), out.String())
	}
	var rec map[string]any
	if err := json.Unmarshal([]byte(lines[0]), &rec); err != nil {
		t.Fatalf("log line is not JSON: %v\n%s", err, lines[0])
	}
	if rec["msg"] != "kept" || rec["addr"] != ":8088" {
		t.Errorf("record = %v, want msg=kept addr=:8088", rec)
	}
}

func TestHealthEndpoint(t *testing.T) {
	c, base, argv := newServer(t, "ok", nil)
	resp := get(t, c, base+"/health")
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	var got map[string]string
	if err := json.Unmarshal([]byte(body(t, resp)), &got); err != nil {
		t.Fatalf("unmarshal health body: %v", err)
	}
	if got["status"] != "ok" {
		t.Errorf("status = %q, want ok", got["status"])
	}
	if got["version"] != Version {
		t.Errorf("version = %q, want %q", got["version"], Version)
	}
	// A cached probe would keep reporting a dead process as healthy.
	if cc := resp.Header.Get("Cache-Control"); cc != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", cc)
	}
	// The probe must not be a way to make an unauthenticated caller run bd.
	if _, err := os.Stat(argv); err == nil {
		t.Error("/health shelled out to bd")
	}
}

func TestHTTPServerTimeouts(t *testing.T) {
	srv := httpServer(":8088", http.NewServeMux())
	if srv.ReadTimeout == 0 || srv.ReadHeaderTimeout == 0 ||
		srv.WriteTimeout == 0 || srv.IdleTimeout == 0 {
		t.Errorf("a timeout is unset: read=%v header=%v write=%v idle=%v",
			srv.ReadTimeout, srv.ReadHeaderTimeout, srv.WriteTimeout, srv.IdleTimeout)
	}
	// A WriteTimeout inside bd's own budget would truncate a slow read into a
	// broken response instead of letting it fail as a bd error.
	if srv.WriteTimeout <= bdTimeout {
		t.Errorf("WriteTimeout %v does not clear bdTimeout %v", srv.WriteTimeout, bdTimeout)
	}
	if srv.ReadHeaderTimeout > srv.ReadTimeout {
		t.Errorf("ReadHeaderTimeout %v exceeds ReadTimeout %v", srv.ReadHeaderTimeout, srv.ReadTimeout)
	}
}

func TestSecurityHeaders(t *testing.T) {
	h := securityHeaders(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)

	resp := get(t, srv.Client(), srv.URL+"/")
	want := map[string]string{
		"Content-Security-Policy": csp,
		"Referrer-Policy":         "strict-origin-when-cross-origin",
		"X-Content-Type-Options":  "nosniff",
	}
	for k, v := range want {
		if got := resp.Header.Get(k); got != v {
			t.Errorf("%s = %q, want %q", k, got, v)
		}
	}
	if resp.Header.Get("Permissions-Policy") == "" {
		t.Error("Permissions-Policy is not set")
	}
}

// Fonts are self-hosted, so the page makes no third-party request. Both halves
// are asserted: the policy names no external origin, and the shipped index.html
// asks for none either, so neither can drift back without the other noticing.
func TestCSPIsSameOriginOnly(t *testing.T) {
	if strings.Contains(csp, "//") {
		t.Errorf("csp allows an external origin: %s", csp)
	}
	index, err := webFS.ReadFile("web/index.html")
	if err != nil {
		t.Fatalf("read embedded index.html: %v", err)
	}
	if strings.Contains(string(index), "https://") {
		t.Error("index.html loads a third-party resource, which the csp now blocks")
	}
	// Serving plain HTTP behind a TLS-terminating proxy: an upgrade directive
	// would break a direct http:// deployment.
	if strings.Contains(csp, "upgrade-insecure-requests") {
		t.Error("csp upgrades to https, but maggie serves plain http")
	}
}

func TestEnvOr(t *testing.T) {
	t.Setenv("MAGGIE_TEST_ENV", "")
	if got := envOr("MAGGIE_TEST_ENV", "fallback"); got != "fallback" {
		t.Errorf("envOr with an empty value = %q, want fallback", got)
	}
	t.Setenv("MAGGIE_TEST_ENV", "set")
	if got := envOr("MAGGIE_TEST_ENV", "fallback"); got != "set" {
		t.Errorf("envOr = %q, want set", got)
	}
}

// listen picks a free loopback port so serve() can be driven for real.
func listen(t *testing.T) (*http.Server, string) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	addr := ln.Addr().String()
	if err := ln.Close(); err != nil {
		t.Fatalf("close probe listener: %v", err)
	}
	return &http.Server{Addr: addr, ReadHeaderTimeout: time.Second}, "http://" + addr
}

func TestServeDrainsOnCancel(t *testing.T) {
	srv, base := listen(t)
	// The handler is still running when the shutdown signal lands, so a 418 on
	// the client side proves Shutdown waited rather than cutting the connection.
	entered := make(chan struct{})
	released := make(chan struct{})
	srv.Handler = http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		close(entered)
		<-released
		w.WriteHeader(http.StatusTeapot)
	})

	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	go func() { done <- serve(ctx, srv) }()

	codes := make(chan int, 1)
	go func() { codes <- getWhenUp(base) }()

	<-entered
	cancel()
	close(released)

	if code := <-codes; code != http.StatusTeapot {
		t.Errorf("in-flight request got %d, want %d — shutdown cut it short", code, http.StatusTeapot)
	}
	if err := <-done; err != nil {
		t.Errorf("serve after cancel = %v, want nil", err)
	}
}

// getWhenUp retries until serve's listener is accepting, then returns the status.
func getWhenUp(base string) int {
	for range 200 {
		resp, err := http.Get(base + "/")
		if err != nil {
			time.Sleep(10 * time.Millisecond)
			continue
		}
		defer func() { _ = resp.Body.Close() }()
		return resp.StatusCode
	}
	return 0
}

func TestServeReturnsListenError(t *testing.T) {
	// Port 1 is privileged, so ListenAndServe fails immediately and the error
	// must surface rather than being mistaken for a clean shutdown.
	srv := &http.Server{Addr: "127.0.0.1:1", ReadHeaderTimeout: time.Second}
	if err := serve(t.Context(), srv); err == nil {
		t.Error("serve = nil, want the listen failure")
	}
}

func TestUpdateBodyFieldsPassesThroughPointers(t *testing.T) {
	empty := ""
	b := updateBody{
		ID:          "mg-1",
		Actor:       "ana",
		Description: &empty,
		Notes:       &empty,
		Acceptance:  &empty,
	}
	f, err := b.fields()
	if err != nil {
		t.Fatalf("fields: %v", err)
	}
	// nil would mean "leave unchanged"; these were explicitly cleared.
	if f.Description == nil || f.Notes == nil || f.Acceptance == nil {
		t.Error("cleared text fields were dropped instead of forwarded")
	}
}
