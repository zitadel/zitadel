package cmd

import (
	"bytes"
	"strings"
	"testing"

	"github.com/spf13/viper"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/zitadel/zitadel/internal/command"
	"github.com/zitadel/zitadel/internal/crypto"
	"github.com/zitadel/zitadel/internal/notification/channels/smtp"
)

func testViper(t *testing.T) *viper.Viper {
	t.Helper()
	v := viper.New()
	v.SetConfigType("yaml")
	return v
}

func loadAndUnmarshalHashConfig(t *testing.T, v *viper.Viper, key string) crypto.HashConfig {
	t.Helper()
	var cfg crypto.HashConfig
	require.NoError(t, v.UnmarshalKey(key, &cfg))
	return cfg
}

func loadBaseDefaultConfig(t *testing.T, v *viper.Viper) {
	t.Helper()
	require.NoError(t, v.ReadConfig(bytes.NewBuffer(defaultConfig)))
}

func TestLoadDefaultConfig_NonFIPSPasswordHasher(t *testing.T) {
	v := testViper(t)
	require.NoError(t, loadDefaultConfigInto(v))
	cfg := loadAndUnmarshalHashConfig(t, v, "SystemDefaults.PasswordHasher")
	assert.Equal(t, crypto.HashNameBcrypt, cfg.Hasher.Algorithm)
}

func TestLoadDefaultConfig_NonFIPSSecretHasher(t *testing.T) {
	v := testViper(t)
	require.NoError(t, loadDefaultConfigInto(v))
	cfg := loadAndUnmarshalHashConfig(t, v, "SystemDefaults.SecretHasher")
	assert.Equal(t, crypto.HashNameBcrypt, cfg.Hasher.Algorithm)
}

func TestLoadDefaultConfig_FIPSPasswordHasher(t *testing.T) {
	v := testViper(t)
	loadBaseDefaultConfig(t, v)
	require.NoError(t, applyFipsDefaultOverlay(v))
	cfg := loadAndUnmarshalHashConfig(t, v, "SystemDefaults.PasswordHasher")
	assert.Equal(t, crypto.HashNamePBKDF2, cfg.Hasher.Algorithm)
	assert.Equal(t, 290000, v.GetInt("SystemDefaults.PasswordHasher.Hasher.Rounds"))
	assert.Equal(t, "sha256", v.GetString("SystemDefaults.PasswordHasher.Hasher.Hash"))
	assert.Empty(t, cfg.Verifiers)
}

func TestLoadDefaultConfig_FIPSSecretHasher(t *testing.T) {
	v := testViper(t)
	loadBaseDefaultConfig(t, v)
	require.NoError(t, applyFipsDefaultOverlay(v))
	cfg := loadAndUnmarshalHashConfig(t, v, "SystemDefaults.SecretHasher")
	assert.Equal(t, crypto.HashNamePBKDF2, cfg.Hasher.Algorithm)
	assert.Equal(t, 290000, v.GetInt("SystemDefaults.SecretHasher.Hasher.Rounds"))
	assert.Equal(t, "sha256", v.GetString("SystemDefaults.SecretHasher.Hasher.Hash"))
	assert.Empty(t, cfg.Verifiers)
}

func TestLoadDefaultConfig_FIPSVerifierKeysEmpty(t *testing.T) {
	v := testViper(t)
	loadBaseDefaultConfig(t, v)
	require.NoError(t, applyFipsDefaultOverlay(v))
	assert.Empty(t, v.GetStringSlice("SystemDefaults.PasswordHasher.Verifiers"))
	assert.Empty(t, v.GetStringSlice("SystemDefaults.SecretHasher.Verifiers"))
}

// The environment variables only take effect for keys of the default config
// which are also fields of the config struct.
func TestLoadDefaultConfig_DefaultSMTPProviderFromEnv(t *testing.T) {
	tests := []struct {
		name string
		env  map[string]string
		want command.SMTPConfigurationSMTP
	}{{
		name: "plain auth",
		env: map[string]string{
			"ZITADEL_DEFAULTINSTANCE_SMTPCONFIGURATION_SMTP_PLAINAUTH_USER":     "user",
			"ZITADEL_DEFAULTINSTANCE_SMTPCONFIGURATION_SMTP_PLAINAUTH_PASSWORD": "password",
		},
		want: command.SMTPConfigurationSMTP{
			Host:      "smtp.example.com:587",
			PlainAuth: &smtp.PlainAuthConfig{User: "user", Password: "password"},
		},
	}, {
		name: "former keys",
		env: map[string]string{
			"ZITADEL_DEFAULTINSTANCE_SMTPCONFIGURATION_SMTP_USER":     "user",
			"ZITADEL_DEFAULTINSTANCE_SMTPCONFIGURATION_SMTP_PASSWORD": "password",
		},
		want: command.SMTPConfigurationSMTP{Host: "smtp.example.com:587", User: "user", Password: "password"},
	}}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Setenv("ZITADEL_DEFAULTINSTANCE_SMTPCONFIGURATION_SMTP_HOST", "smtp.example.com:587")
			t.Setenv("ZITADEL_DEFAULTINSTANCE_SMTPCONFIGURATION_TLS", "true")
			t.Setenv("ZITADEL_DEFAULTINSTANCE_SMTPCONFIGURATION_FROM", "noreply@example.com")
			t.Setenv("ZITADEL_DEFAULTINSTANCE_SMTPCONFIGURATION_FROMNAME", "Example")
			t.Setenv("ZITADEL_DEFAULTINSTANCE_SMTPCONFIGURATION_REPLYTOADDRESS", "support@example.com")
			for key, value := range tt.env {
				t.Setenv(key, value)
			}

			v := testViper(t)
			v.AutomaticEnv()
			v.SetEnvPrefix("ZITADEL")
			v.SetEnvKeyReplacer(strings.NewReplacer(".", "_"))
			require.NoError(t, loadDefaultConfigInto(v))

			var config struct {
				DefaultInstance struct {
					SMTPConfiguration *command.SMTPConfiguration
				}
			}
			require.NoError(t, v.Unmarshal(&config))
			assert.Equal(t, &command.SMTPConfiguration{
				SMTP:           tt.want,
				Tls:            true,
				From:           "noreply@example.com",
				FromName:       "Example",
				ReplyToAddress: "support@example.com",
			}, config.DefaultInstance.SMTPConfiguration)
		})
	}
}
