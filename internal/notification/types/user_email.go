package types

import (
	"context"
	"html"
	"strings"
	"time"

	"go.opentelemetry.io/otel/attribute"

	"github.com/zitadel/zitadel/backend/v3/instrumentation/logging"
	"github.com/zitadel/zitadel/backend/v3/instrumentation/metrics"
	"github.com/zitadel/zitadel/internal/domain"
	"github.com/zitadel/zitadel/internal/eventstore"
	zchannels "github.com/zitadel/zitadel/internal/notification/channels"
	"github.com/zitadel/zitadel/internal/notification/channels/email"
	"github.com/zitadel/zitadel/internal/notification/channels/smtp"
	"github.com/zitadel/zitadel/internal/notification/messages"
	"github.com/zitadel/zitadel/internal/notification/senders"
	"github.com/zitadel/zitadel/internal/notification/templates"
	"github.com/zitadel/zitadel/internal/query"
	"github.com/zitadel/zitadel/internal/zerrors"
)

func generateEmail(
	ctx context.Context,
	channels ChannelChains,
	config *email.Config,
	rule smtp.Rule,
	user *query.NotifyUser,
	template string,
	data templates.TemplateData,
	args map[string]interface{},
	lastEmail bool,
	triggeringEventType eventstore.EventType,
	deliveryInfo *senders.DeliveryInfo,
) error {
	recipient := user.VerifiedEmail
	if lastEmail {
		recipient = user.LastEmail
	}
	if config.SMTPConfig != nil && rule.SuppressReservedRecipientDomains && domain.EmailAddress(recipient).IsReservedDomain() {
		// The notification is handled as sent, but the email is not sent to the provider,
		// as the recipient domain can never receive it and the email would only bounce.
		// This is checked before the channels are created, so no connection to the provider is made.
		if deliveryInfo != nil {
			deliveryInfo.DeliverySuppressed = true
		}
		countSuppressedEmail(ctx, recipient, triggeringEventType)
		return nil
	}
	if config.SMTPConfig != nil && rule.Limit != nil {
		// Like the suppression, the limit is checked before the channels are created.
		if err := checkEmailLimit(ctx, channels, rule.Limit, config.ProviderConfig); err != nil {
			return err
		}
	}
	if deliveryInfo != nil && config.ProviderConfig != nil {
		// The provider is stated on the sent event, which is only created if the email was handled successfully.
		deliveryInfo.ProviderID = config.ProviderConfig.ID
	}
	// The channels connect to the provider and are closed when the message is handled.
	// They are therefore only created once the email is ready to be sent.
	emailChannels, err := channels.Email(ctx, config)
	logging.OnError(ctx, err).Error("could not create email channel")
	if emailChannels == nil || emailChannels.Len() == 0 {
		return zchannels.NewCancelError(
			zerrors.ThrowPreconditionFailed(nil, "MAIL-w8nfow", "Errors.Notification.Channels.NotPresent"),
		)
	}
	if config.SMTPConfig != nil {
		message := &messages.Email{
			Recipients:          []string{recipient},
			Subject:             data.Subject,
			Content:             html.UnescapeString(template),
			Headers:             rule.Headers,
			TriggeringEventType: triggeringEventType,
		}
		return emailChannels.HandleMessage(message)
	}
	if config.WebhookConfig != nil {
		caseArgs := make(map[string]interface{}, len(args))
		for k, v := range args {
			caseArgs[strings.ToLower(string(k[0]))+k[1:]] = v
		}
		contextInfo := map[string]interface{}{
			"recipientEmailAddress": recipient,
			"eventType":             triggeringEventType,
			"provider":              config.ProviderConfig,
		}

		message := &messages.JSON{
			Serializable: &serializableData{
				ContextInfo:  contextInfo,
				TemplateData: data,
				Args:         caseArgs,
			},
			TriggeringEventType: triggeringEventType,
		}
		webhookChannels, err := channels.Webhook(ctx, *config.WebhookConfig)
		if err != nil {
			return err
		}
		return webhookChannels.HandleMessage(message)
	}
	return zchannels.NewCancelError(
		zerrors.ThrowPreconditionFailed(nil, "MAIL-83nof", "Errors.Notification.Channels.NotPresent"),
	)
}

// checkEmailLimit rejects the notification if the instance already sent as many emails
// through the provider within the window as the limit of the operator rule allows.
// The emails are counted by the sent events stating the provider.
// Without its ID the limit cannot be applied, so the email is not sent.
func checkEmailLimit(ctx context.Context, channels ChannelChains, limit *smtp.RuleLimit, provider *email.Provider) error {
	if provider == nil || provider.ID == "" {
		logging.Warn(ctx, "email not sent, the limit of the provider cannot be applied without the ID of the provider")
		return zerrors.ThrowInternal(nil, "MAIL-Lm1t0", "Errors.Internal")
	}
	since := time.Now().Add(-time.Duration(limit.Window))
	sent, err := channels.SentEmails(ctx, provider.ID, since, limit.Count)
	if err != nil {
		return err
	}
	if sent >= limit.Count {
		return zchannels.NewRejectedError(zchannels.RejectionReasonLimitExceeded, provider.ID)
	}
	return nil
}

func countSuppressedEmail(ctx context.Context, recipient string, triggeringEventType eventstore.EventType) {
	// only the domain of the parsed address is logged, any other part of the recipient could contain personal data
	logging.Debug(ctx, "email to reserved recipient domain not sent", "domain", domain.EmailAddress(recipient).ParsedDomain(), "eventType", triggeringEventType)
	err := metrics.AddCount(ctx, SuppressedEmailsCounter, 1, map[string]attribute.Value{
		"triggering_event_type": attribute.StringValue(string(triggeringEventType)),
	})
	logging.OnError(ctx, err).Warn("incrementing counter metric failed", "name", SuppressedEmailsCounter)
}

func mapNotifyUserToArgs(user *query.NotifyUser, args map[string]interface{}) map[string]interface{} {
	if args == nil {
		args = make(map[string]interface{})
	}
	args["UserID"] = user.ID
	args["OrgID"] = user.ResourceOwner
	args["UserName"] = user.Username
	args["FirstName"] = user.FirstName
	args["LastName"] = user.LastName
	args["NickName"] = user.NickName
	args["DisplayName"] = user.DisplayName
	args["LastEmail"] = user.LastEmail
	args["VerifiedEmail"] = user.VerifiedEmail
	args["LastPhone"] = user.LastPhone
	args["VerifiedPhone"] = user.VerifiedPhone
	args["PreferredLoginName"] = user.PreferredLoginName
	args["LoginName"] = user.PreferredLoginName // some endpoint promoted LoginName instead of PreferredLoginName
	args["LoginNames"] = user.LoginNames
	args["PasswordSet"] = user.PasswordSet
	args["ChangeDate"] = user.ChangeDate
	args["CreationDate"] = user.CreationDate
	return args
}
