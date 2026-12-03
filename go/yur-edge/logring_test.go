package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestLogRingTertimpaDanUrutan(t *testing.T) {
	ring := newRequestLogRing(3)
	for i := 0; i < 5; i++ {
		ring.add(logEntry{Path: fmt.Sprintf("/p%d", i), Status: 200})
	}
	entries := ring.entries()
	if len(entries) != 3 || entries[0].Path != "/p4" || entries[2].Path != "/p2" {
		t.Fatalf("urutan/isi salah: %+v", entries)
	}
	if snap := ring.snapshot(); snap.Dropped != 2 || snap.Entries != 3 {
		t.Fatalf("snapshot salah: %+v", snap)
	}
	if newRequestLogRing(0) != nil {
		t.Fatal("kapasitas 0 harus mati (nil)")
	}
}

func TestLogzSearch(t *testing.T) {
	edge := edgeDenganFitur(t, upstream(t).URL)
	get(t, edge.URL+"/echo?token=rahasia") // query tidak boleh tersimpan
	get(t, edge.URL+"/tidak-ada")
	logz := func(query string) (int, map[string]any) {
		status, _, body := get(t, edge.URL+"/logz"+query)
		var decoded map[string]any
		_ = json.Unmarshal([]byte(body), &decoded)
		return status, decoded
	}
	status, body := logz("?q=echo")
	if status != http.StatusOK || body["matched"] != float64(1) {
		t.Fatalf("q=echo: status %d body %v", status, body)
	}
	if path := body["entries"].([]any)[0].(map[string]any)["path"]; path != "/echo" {
		t.Fatalf("path tersimpan %v, query harus dibuang", path)
	}
	if _, body := logz("?status=2xx"); body["matched"] == float64(0) {
		t.Fatalf("status=2xx harus cocok: %v", body)
	}
	if _, body := logz("?method=POST"); body["matched"] != float64(0) {
		t.Fatalf("method=POST harus kosong: %v", body)
	}
	for _, bad := range []string{"?limit=0", "?limit=abc", "?status=999", "?status=xx"} {
		if status, _ := logz(bad); status != http.StatusBadRequest {
			t.Fatalf("%s status %d, mau 400", bad, status)
		}
	}
}

func TestLogzMatiTidakTerdaftar(t *testing.T) {
	edge := testEdge(t, upstream(t).URL, 0) // ring+cache mati (default)
	if status, _, _ := get(t, edge.URL+"/logz"); status != http.StatusNotFound {
		t.Fatalf("/logz saat mati status %d, mau 404 upstream", status)
	}
	_, _, body := get(t, edge.URL+"/statusz")
	var decoded map[string]any
	_ = json.Unmarshal([]byte(body), &decoded)
	if _, ok := decoded["assetCache"]; ok {
		t.Fatal("assetCache harus absen saat cache mati")
	}
	if _, ok := decoded["logRing"]; ok {
		t.Fatal("logRing harus absen saat ring mati")
	}
}

func TestStatuszDanMetricsFiturAktif(t *testing.T) {
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "aset")
	}))
	defer up.Close()
	edge := edgeDenganFitur(t, up.URL)
	get(t, edge.URL+"/static/app.css") // miss
	get(t, edge.URL+"/static/app.css") // hit
	_, _, body := get(t, edge.URL+"/statusz")
	var decoded map[string]any
	_ = json.Unmarshal([]byte(body), &decoded)
	cache, ok := decoded["assetCache"].(map[string]any)
	if !ok || cache["hits"] != float64(1) || cache["entries"] != float64(1) {
		t.Fatalf("statusz assetCache salah: %v", decoded["assetCache"])
	}
	if _, ok := decoded["logRing"].(map[string]any); !ok {
		t.Fatalf("statusz logRing absen: %v", decoded)
	}
	_, _, metrics := get(t, edge.URL+"/metrics")
	if !strings.Contains(metrics, "yur_edge_asset_cache_hits_total 1") ||
		!strings.Contains(metrics, "yur_edge_asset_cache_entries 1") {
		t.Fatalf("metrik cache tidak ada:\n%s", metrics)
	}
}
