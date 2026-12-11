package core

import (
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// notificationSmtpRow is one notification_smtp_settings row. The password only
// ever exists here as ciphertext and leaves as hasPassword.
type notificationSmtpRow struct {
	host        string
	port        int
	username    *string
	hasPassword bool
	fromAddress string
	fromName    *string
	security    string
	enabled     bool
	version     string
	updatedAt   time.Time
}

const selectNotificationSmtp = `
SELECT host, port, username, (password_encrypted IS NOT NULL), from_address, from_name,
       security, enabled, metadata_version, updated_at
FROM notification_smtp_settings WHERE organization_id=$1`

func scanNotificationSmtp(row pgx.Row) (notificationSmtpRow, error) {
	var r notificationSmtpRow
	err := row.Scan(&r.host, &r.port, &r.username, &r.hasPassword, &r.fromAddress, &r.fromName,
		&r.security, &r.enabled, &r.version, &r.updatedAt)
	return r, err
}

func (r notificationSmtpRow) view(orgID string) coreapi.NotificationSmtpSettings {
	return coreapi.NotificationSmtpSettings{
		Enabled:         r.enabled,
		FromAddress:     r.fromAddress,
		FromName:        nullableNotificationText(r.fromName),
		HasPassword:     r.hasPassword,
		Host:            r.host,
		MetadataVersion: r.version,
		OrganizationId:  coreapi.Id(orgID),
		Port:            r.port,
		Security:        coreapi.NotificationSmtpSecurity(r.security),
		UpdatedAt:       r.updatedAt,
		Username:        nullableNotificationText(r.username),
	}
}

// getNotificationSmtpSettings answers the authoritative defaults before the
// first save so a console can render the form (Spec §1.3).
func (s *projectSession) getNotificationSmtpSettings(scope notificationScope) (*projectResponse, error) {
	row, err := scanNotificationSmtp(s.tx.QueryRow(s.ctx, selectNotificationSmtp, scope.organizationID))
	if errors.Is(err, pgx.ErrNoRows) {
		row = notificationSmtpRow{
			port:      587,
			security:  "starttls",
			version:   "initial",
			updatedAt: time.Now().UTC(),
		}
	} else if err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: row.view(scope.organizationID), etag: webhookETag(row.version)}, nil
}

// smtpRequiredText reads one required string member of the settings body.
func smtpRequiredText(body map[string]json.RawMessage, key string, minRunes, maxRunes int) (string, *projectResponse) {
	var value string
	raw, ok := body[key]
	if !ok || string(raw) == "null" || json.Unmarshal(raw, &value) != nil {
		return "", invalid("/" + key)
	}
	trimmed := strings.TrimSpace(value)
	if trimmed == "" || utf8.RuneCountInString(trimmed) > maxRunes || utf8.RuneCountInString(trimmed) < minRunes || hasControlCharacter(value) {
		return "", invalid("/" + key)
	}
	return trimmed, nil
}

func (s *projectSession) updateNotificationSmtpSettings(scope notificationScope) (*projectResponse, error) {
	body := s.wire.body
	if len(body) == 0 {
		return invalid(""), nil
	}
	if reject := allowBodyKeys(body, "host", "port", "username", "password", "fromAddress", "fromName", "security", "enabled"); reject != nil {
		return reject, nil
	}
	host, reject := smtpRequiredText(body, "host", 1, 255)
	if reject != nil {
		return reject, nil
	}
	// Hostnames are case-insensitive; the Worker dials the stored value, so it
	// is stored lower-cased. An IPv6 literal is stored unbracketed so the
	// Worker can join the port.
	host = strings.ToLower(strings.TrimPrefix(strings.TrimSuffix(host, "]"), "["))
	if reject := s.validateNotificationSmtpHost(host); reject != nil {
		return reject, nil
	}
	var port int
	if raw, ok := body["port"]; !ok || string(raw) == "null" || json.Unmarshal(raw, &port) != nil || port < 1 || port > 65535 {
		return invalid("/port"), nil
	}
	fromAddress, reject := smtpRequiredText(body, "fromAddress", 3, 320)
	if reject != nil {
		return reject, nil
	}
	if !isBareMailAddress(fromAddress, 3, 320) {
		return invalid("/fromAddress"), nil
	}
	fromNameMember := bodyMember(body, "fromName")
	var fromName *string
	if value, ok := fromNameMember.text(); ok {
		trimmed := strings.TrimSpace(value)
		if trimmed == "" || utf8.RuneCountInString(value) > 120 || hasControlCharacter(value) {
			return invalid("/fromName"), nil
		}
		fromName = &trimmed
	} else if fromNameMember.present && !fromNameMember.isNull() {
		return invalid("/fromName"), nil
	}
	security, ok := bodyMember(body, "security").text()
	if !ok || !slices.Contains(notificationSmtpSecurities[:], security) {
		return invalid("/security"), nil
	}
	enabled, ok := bodyMember(body, "enabled").flag()
	if !ok {
		return invalid("/enabled"), nil
	}

	// username and password are an all-or-nothing pair: an omitted password
	// keeps the stored one, an explicit null clears it.
	var currentUsername, currentPassword *string
	err := s.tx.QueryRow(s.ctx, `SELECT username, password_encrypted FROM notification_smtp_settings
	 WHERE organization_id=$1 FOR UPDATE`, scope.organizationID).Scan(&currentUsername, &currentPassword)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return nil, err
	}
	nextUsername := currentUsername
	usernameMember := bodyMember(body, "username")
	if value, ok := usernameMember.text(); ok {
		if utf8.RuneCountInString(value) > 255 || hasControlCharacter(value) || value == "" {
			return invalid("/username"), nil
		}
		nextUsername = &value
	} else if usernameMember.present {
		if !usernameMember.isNull() {
			return invalid("/username"), nil
		}
		nextUsername = nil
	}
	nextPassword := currentPassword
	passwordMember := bodyMember(body, "password")
	if value, ok := passwordMember.text(); ok {
		if utf8.RuneCountInString(value) > webhookMaxSecretRunes || hasControlCharacter(value) || value == "" {
			return invalid("/password"), nil
		}
		ciphertext, err := s.api.sealNotificationSecret(value)
		if err != nil {
			return nil, err
		}
		nextPassword = &ciphertext
	} else if passwordMember.present {
		if !passwordMember.isNull() {
			return invalid("/password"), nil
		}
		nextPassword = nil
	} else if usernameMember.isNull() {
		// A null username clears the whole pair, so an omitted password must
		// not resurrect a credential without its user.
		nextPassword = nil
	}
	if (nextUsername == nil) != (nextPassword == nil) {
		return invalid("/password"), nil
	}
	version := randomSecretToken()
	// The upsert keeps two concurrent first saves from racing on the primary key;
	// the row lock above already serializes writers of an existing row.
	if _, err = s.tx.Exec(s.ctx, `INSERT INTO notification_smtp_settings(
		organization_id, host, port, username, password_encrypted, from_address, from_name,
		security, enabled, metadata_version)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
		ON CONFLICT (organization_id) DO UPDATE SET
			host = excluded.host, port = excluded.port, username = excluded.username,
			password_encrypted = excluded.password_encrypted, from_address = excluded.from_address,
			from_name = excluded.from_name, security = excluded.security, enabled = excluded.enabled,
			updated_at = clock_timestamp(), metadata_version = excluded.metadata_version`,
		scope.organizationID, host, port, nextUsername, nextPassword, fromAddress, fromName, security,
		enabled, version); err != nil {
		return nil, err
	}
	row, err := scanNotificationSmtp(s.tx.QueryRow(s.ctx, selectNotificationSmtp, scope.organizationID))
	if err != nil {
		return nil, err
	}
	return &projectResponse{status: 200, body: row.view(scope.organizationID), etag: webhookETag(row.version)}, nil
}
