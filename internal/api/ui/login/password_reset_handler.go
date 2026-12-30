package login

import (
	"net/http"
	"net/url"

	"github.com/zitadel/zitadel/internal/domain"
	"github.com/zitadel/zitadel/internal/zerrors"
)

const (
	tmplPasswordResetDone = "passwordresetdone"
)

func (l *Login) handlePasswordReset(w http.ResponseWriter, r *http.Request) {
	authReq, err := l.ensureAuthRequest(r)
	if err != nil {
		l.renderError(w, r, authReq, err)
		return
	}
	// We check if the user really exists or if it is just a placeholder or an unknown user.
	// In theory, we could also check for the unknownUserID constant. However, that could disclose
	// information about the existence of a user to an attacker if they check response times,
	// since those requests would take shorter than the ones for real users.
	user, err := l.query.GetUserByID(setContext(r.Context(), authReq.UserOrgID), true, authReq.UserID)
	if err != nil {
		if authReq.LoginPolicy.IgnoreUnknownUsernames && zerrors.IsNotFound(err) {
			// Redirect like for an existing user, so the response does not disclose whether the user exists.
			l.redirectToPasswordResetDone(w, r, authReq.ID)
			return
		}
		l.renderPasswordResetDone(w, r, authReq, err)
		return
	}
	_, err = l.command.RequestSetPassword(setContext(r.Context(), authReq.UserOrgID), user.ID, authReq.UserOrgID, domain.NotificationTypeEmail, authReq.ID)
	if err != nil {
		l.renderPasswordResetDone(w, r, authReq, err)
		return
	}
	l.redirectToPasswordResetDone(w, r, authReq.ID)
}

// redirectToPasswordResetDone sends the browser to the page confirming that the reset code was sent.
// The URL left in the browser (address bar, history, restored tabs) must not be the one that sends the code,
// otherwise every reload or restored tab creates a new code, sends another email and invalidates the previous code.
func (l *Login) redirectToPasswordResetDone(w http.ResponseWriter, r *http.Request, authReqID string) {
	http.Redirect(w, r, passwordResetDoneURL(l.renderer.pathPrefix, authReqID), http.StatusSeeOther)
}

func passwordResetDoneURL(pathPrefix, authReqID string) string {
	return pathPrefix + EndpointPasswordResetDone + "?" + url.Values{QueryAuthRequestID: {authReqID}}.Encode()
}

// handlePasswordResetDone renders the confirmation page and does not request a new code itself.
// Loading the auth request can still send the initial code to a user without a password who never received one,
// as on any other login page. After [Login.handlePasswordReset] a code already exists, so nothing is sent.
func (l *Login) handlePasswordResetDone(w http.ResponseWriter, r *http.Request) {
	authReq, err := l.ensureAuthRequest(r)
	if err != nil {
		l.renderError(w, r, authReq, err)
		return
	}
	l.renderPasswordResetDone(w, r, authReq, nil)
}

func (l *Login) renderPasswordResetDone(w http.ResponseWriter, r *http.Request, authReq *domain.AuthRequest, err error) {
	translator := l.getTranslator(r.Context(), authReq)
	data := l.getUserData(r, authReq, translator, "PasswordResetDone.Title", "PasswordResetDone.Description", err)
	l.renderer.RenderTemplate(w, r, translator, l.renderer.Templates[tmplPasswordResetDone], data, nil)
}
