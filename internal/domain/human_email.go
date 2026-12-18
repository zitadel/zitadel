package domain

import (
	"errors"
	"io"
	"net/mail"
	"strings"
	"time"

	"github.com/zitadel/zitadel/internal/crypto"
	es_models "github.com/zitadel/zitadel/internal/eventstore/v1/models"
	"github.com/zitadel/zitadel/internal/zerrors"
)

type EmailAddress string

var errEmailNameProvided = errors.New("email with name provided")

func (e EmailAddress) Validate() error {
	if e == "" {
		return zerrors.ThrowInvalidArgument(nil, "EMAIL-spblu", "Errors.User.Email.Empty")
	}
	p, err := mail.ParseAddress(string(e))
	if err != nil {
		return zerrors.ThrowInvalidArgument(err, "EMAIL-599BI", "Errors.User.Email.Invalid")
	}
	if p.Name != "" {
		return zerrors.ThrowInvalidArgument(errEmailNameProvided, "EMAIL-599GV", "Errors.User.Email.Invalid")
	}
	// #3919: the domain part must contain a dot (rejects single-label
	// domains like test@test which net/mail.ParseAddress accepts)
	if at := strings.LastIndex(p.Address, "@"); at < 0 ||
		!strings.Contains(p.Address[at+1:], ".") {
		return zerrors.ThrowInvalidArgument(nil, "EMAIL-bb39i", "Errors.User.Email.Invalid")
	}
	return nil
}

func (e EmailAddress) Normalize() EmailAddress {
	return EmailAddress(strings.TrimSpace(string(e)))
}

// Domain returns the part of the address after the last @.
// It returns an empty string if the address does not contain an @.
func (e EmailAddress) Domain() string {
	address := string(e.Normalize())
	index := strings.LastIndex(address, "@")
	if index < 0 {
		return ""
	}
	return address[index+1:]
}

// ParsedDomain returns the domain of the address, which can be written in any valid form,
// like <user@example.com> or with a comment. Nothing but the domain is returned.
// It returns an empty string if the address is not valid.
func (e EmailAddress) ParsedDomain() string {
	parsed, err := mail.ParseAddress(string(e))
	if err != nil {
		return ""
	}
	return EmailAddress(parsed.Address).Domain()
}

// reservedDomains are reserved by RFC 2606 and RFC 6761 and can never receive emails.
// Subdomains of them are reserved as well.
var reservedDomains = []string{
	"example.com",
	"example.net",
	"example.org",
	"localhost",
	"test",
	"example",
	"invalid",
}

// IsReservedDomain reports whether the domain of the address is reserved (RFC 2606, RFC 6761)
// and can therefore never receive an email, e.g. example.com or user.test.
func (e EmailAddress) IsReservedDomain() bool {
	// a valid address can be written in other forms, which must not hide its domain
	domain := e.ParsedDomain()
	if domain == "" {
		domain = e.Domain()
	}
	domain = strings.ToLower(strings.TrimSuffix(domain, "."))
	for _, reserved := range reservedDomains {
		if domain == reserved || strings.HasSuffix(domain, "."+reserved) {
			return true
		}
	}
	return false
}

type Email struct {
	es_models.ObjectRoot

	EmailAddress    EmailAddress
	IsEmailVerified bool
	// PlainCode is set by the command and can be used to return it to the caller (API)
	PlainCode *string
}

type EmailCode struct {
	es_models.ObjectRoot

	Code   *crypto.CryptoValue
	Expiry time.Duration
}

func (e *Email) Validate() error {
	if e == nil {
		return zerrors.ThrowInvalidArgument(nil, "EMAIL-spblu", "Errors.User.Email.Empty")
	}
	return e.EmailAddress.Validate()
}

func NewEmailCode(emailGenerator crypto.Generator) (*EmailCode, string, error) {
	emailCodeCrypto, code, err := crypto.NewCode(emailGenerator)
	if err != nil {
		return nil, "", err
	}
	return &EmailCode{
		Code:   emailCodeCrypto,
		Expiry: emailGenerator.Expiry(),
	}, code, nil
}

type ConfirmURLData struct {
	UserID string
	Code   string
	OrgID  string
}

// RenderConfirmURLTemplate parses and renders tmpl.
// userID, code and orgID are passed into the [ConfirmURLData].
func RenderConfirmURLTemplate(w io.Writer, tmpl, userID, code, orgID string) error {
	return renderURLTemplate(w, tmpl, &ConfirmURLData{userID, code, orgID})
}
