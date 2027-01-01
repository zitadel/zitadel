package farazsms

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/zitadel/zitadel/internal/eventstore"
	"github.com/zitadel/zitadel/internal/notification/channels"
	"github.com/zitadel/zitadel/internal/notification/messages"
)

type nonSMSMessage struct{}

func (m *nonSMSMessage) GetContent() (string, error)                   { return "", nil }
func (m *nonSMSMessage) GetTriggeringEventType() eventstore.EventType  { return "" }

func TestConfigIsValid(t *testing.T) {
	tests := []struct {
		name string
		cfg  *Config
		want bool
	}{
		{name: "nil config", cfg: nil, want: false},
		{name: "missing api key", cfg: &Config{LineNumber: "3000505"}, want: false},
		{name: "missing line number", cfg: &Config{APIKey: "test-key"}, want: false},
		{name: "valid config", cfg: &Config{APIKey: "test-key", LineNumber: "3000505"}, want: true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := tc.cfg.IsValid(); got != tc.want {
				t.Fatalf("IsValid() = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestInitChannel_SimpleSMS(t *testing.T) {
	var gotPath, gotAPIKey, gotContentType, gotAccept string
	var gotPayload simpleSMSRequest

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotAPIKey = r.Header.Get("Api-Key")
		gotContentType = r.Header.Get("Content-Type")
		gotAccept = r.Header.Get("Accept")
		if err := json.NewDecoder(r.Body).Decode(&gotPayload); err != nil {
			t.Errorf("failed to decode request body: %v", err)
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	}))
	defer srv.Close()

	ch := InitChannel(Config{
		APIKey:       "secret-api-key",
		LineNumber:   "3000505",
		BaseURL:      srv.URL,
		NumberFormat: "e164",
		HTTPClient:   srv.Client(),
	})

	err := ch.HandleMessage(&messages.SMS{
		RecipientPhoneNumber: "+989120000000",
		Content:              "Your ZITADEL code is 123456",
	})
	if err != nil {
		t.Fatalf("HandleMessage() unexpected error: %v", err)
	}
	if gotPath != "/ws/v1/sms/simple" {
		t.Fatalf("path = %q, want /ws/v1/sms/simple", gotPath)
	}
	if gotAPIKey != "secret-api-key" {
		t.Fatalf("Api-Key = %q, want secret-api-key", gotAPIKey)
	}
	if gotContentType != "application/json" || gotAccept != "application/json" {
		t.Fatalf("headers Content-Type=%q Accept=%q", gotContentType, gotAccept)
	}
	if gotPayload.LineNumber != "3000505" || gotPayload.Text != "Your ZITADEL code is 123456" || len(gotPayload.Recipients) != 1 || gotPayload.Recipients[0] != "+989120000000" || gotPayload.NumberFormat != "e164" {
		t.Fatalf("unexpected payload: %+v", gotPayload)
	}
}

func TestInitChannel_PatternSMS(t *testing.T) {
	var gotPath string
	var gotPayload patternSMSRequest

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		if err := json.NewDecoder(r.Body).Decode(&gotPayload); err != nil {
			t.Errorf("failed to decode request body: %v", err)
		}
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	}))
	defer srv.Close()

	ch := InitChannel(Config{
		APIKey:       "secret-api-key",
		LineNumber:   "3000505",
		BaseURL:      srv.URL,
		NumberFormat: "e164",
		PatternCode:  "otp-login",
		HTTPClient:   srv.Client(),
	})

	err := ch.HandleMessage(&messages.SMS{
		RecipientPhoneNumber: "+989120000000",
		Content:              "654321",
	})
	if err != nil {
		t.Fatalf("HandleMessage() unexpected error: %v", err)
	}
	if gotPath != "/ws/v1/sms/pattern" {
		t.Fatalf("path = %q, want /ws/v1/sms/pattern", gotPath)
	}
	if gotPayload.Code != "otp-login" || gotPayload.Attributes["code"] != "654321" || gotPayload.Recipient != "+989120000000" || gotPayload.LineNumber != "3000505" {
		t.Fatalf("unexpected pattern payload: %+v", gotPayload)
	}
}

func TestInitChannel_Errors(t *testing.T) {
	t.Run("4xx returns CancelError", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"message":"invalid api key"}`))
		}))
		defer srv.Close()

		ch := InitChannel(Config{APIKey: "bad", LineNumber: "3000505", BaseURL: srv.URL, HTTPClient: srv.Client()})
		err := ch.HandleMessage(&messages.SMS{RecipientPhoneNumber: "+989120000000", Content: "test"})
		var cancelErr *channels.CancelError
		if !errors.As(err, &cancelErr) {
			t.Fatalf("expected CancelError, got %T: %v", err, err)
		}
	})

	t.Run("5xx returns retryable error", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`{"message":"server error"}`))
		}))
		defer srv.Close()

		ch := InitChannel(Config{APIKey: "key", LineNumber: "3000505", BaseURL: srv.URL, HTTPClient: srv.Client()})
		err := ch.HandleMessage(&messages.SMS{RecipientPhoneNumber: "+989120000000", Content: "test"})
		if err == nil {
			t.Fatal("expected error for 500 response")
		}
		var cancelErr *channels.CancelError
		if errors.As(err, &cancelErr) {
			t.Fatalf("expected retryable error, got CancelError: %v", err)
		}
	})

	t.Run("non-SMS message returns error", func(t *testing.T) {
		ch := InitChannel(Config{APIKey: "key", LineNumber: "3000505"})
		if err := ch.HandleMessage(&nonSMSMessage{}); err == nil {
			t.Fatal("expected error for non-SMS message")
		}
	})
}
