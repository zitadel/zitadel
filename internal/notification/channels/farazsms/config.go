package farazsms

import "net/http"

const DefaultBaseURL = "https://api.farazsms.com"

// Config holds configuration for the Faraz SMS notification channel.
// API documentation: https://docs.farazsms.com
type Config struct {
	APIKey       string
	LineNumber   string
	BaseURL      string
	NumberFormat string
	PatternCode  string
	PatternParam string
	HTTPClient   *http.Client
}

func (c *Config) IsValid() bool {
	return c != nil && c.APIKey != "" && c.LineNumber != ""
}

func (c *Config) baseURL() string {
	if c.BaseURL != "" {
		return c.BaseURL
	}
	return DefaultBaseURL
}

func (c *Config) patternParam() string {
	if c.PatternParam != "" {
		return c.PatternParam
	}
	return "code"
}
