package farazsms

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/zitadel/logging"

	"github.com/zitadel/zitadel/internal/notification/channels"
	"github.com/zitadel/zitadel/internal/notification/messages"
	"github.com/zitadel/zitadel/internal/zerrors"
)

type simpleSMSRequest struct {
	LineNumber   string   `json:"line_number"`
	Text         string   `json:"text"`
	Recipients   []string `json:"recipients"`
	NumberFormat string   `json:"number_format,omitempty"`
}

type patternSMSRequest struct {
	Code         string            `json:"code"`
	Attributes   map[string]string `json:"attributes"`
	Recipient    string            `json:"recipient"`
	LineNumber   string            `json:"line_number"`
	NumberFormat string            `json:"number_format,omitempty"`
}

func InitChannel(config Config) channels.NotificationChannel {
	httpClient := config.HTTPClient
	if httpClient == nil {
		httpClient = &http.Client{Timeout: 15 * time.Second}
	}
	baseURL := strings.TrimRight(config.baseURL(), "/")
	logging.Debug("successfully initialized farazsms sms channel")

	return channels.HandleMessageFunc(func(message channels.Message) error {
		smsMsg, ok := message.(*messages.SMS)
		if !ok {
			return zerrors.ThrowInternal(nil, "FARAZ-s0pLc", "message is not SMS")
		}

		lineNumber := config.LineNumber
		if lineNumber == "" {
			lineNumber = smsMsg.SenderPhoneNumber
		}

		var endpoint string
		var payload any
		if config.PatternCode != "" {
			endpoint = baseURL + "/ws/v1/sms/pattern"
			payload = patternSMSRequest{
				Code: config.PatternCode,
				Attributes: map[string]string{
					config.patternParam(): smsMsg.Content,
				},
				Recipient:    smsMsg.RecipientPhoneNumber,
				LineNumber:   lineNumber,
				NumberFormat: config.NumberFormat,
			}
		} else {
			endpoint = baseURL + "/ws/v1/sms/simple"
			payload = simpleSMSRequest{
				LineNumber:   lineNumber,
				Text:         smsMsg.Content,
				Recipients:   []string{smsMsg.RecipientPhoneNumber},
				NumberFormat: config.NumberFormat,
			}
		}

		bodyBytes, err := json.Marshal(payload)
		if err != nil {
			return zerrors.ThrowInternal(err, "FARAZ-m4rsh", "could not marshal farazsms payload")
		}

		req, err := http.NewRequest(http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
		if err != nil {
			return zerrors.ThrowInternal(err, "FARAZ-r3qst", "could not create farazsms request")
		}
		req.Header.Set("Api-Key", config.APIKey)
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Accept", "application/json")

		resp, err := httpClient.Do(req)
		if err != nil {
			return zerrors.ThrowInternal(err, "FARAZ-s3nd1", "could not send sms via farazsms")
		}
		defer resp.Body.Close()

		respBody, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))

		if resp.StatusCode >= 400 && resp.StatusCode < 500 {
			apiErr := fmt.Errorf("farazsms client error (%d): %s", resp.StatusCode, strings.TrimSpace(string(respBody)))
			logging.WithFields(
				"status", resp.StatusCode,
				"instanceID", smsMsg.InstanceID,
				"jobID", smsMsg.JobID,
				"userID", smsMsg.UserID,
			).Warn("farazsms send sms client error")
			return channels.NewCancelError(apiErr)
		}

		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			apiErr := fmt.Errorf("farazsms server error (%d): %s", resp.StatusCode, strings.TrimSpace(string(respBody)))
			return zerrors.ThrowInternal(apiErr, "FARAZ-s3nd2", "farazsms returned non-success status")
		}

		return nil
	})
}
