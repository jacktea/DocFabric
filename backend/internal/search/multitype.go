package search

import (
	"strings"
	"time"
)

// FileTruthRow is the editable truth of one active file document joined from
// documents, document_file_states, document_file_versions (current_version) and spaces.
type FileTruthRow struct {
	DocumentID       string
	ProjectID        string
	SpaceID          string
	OwnerUserID      *string
	EditorialState   string
	Approved         *int64
	Review           *int64
	MetadataVersion  string
	Title            string
	Description      string
	OriginalFilename string
	Extension        string
	MediaType        string
	Audience         string
	UpdatedAt        time.Time
}

// BoardTruthRow is the editable truth of one active standalone board joined
// from documents, document_board_states and spaces.
type BoardTruthRow struct {
	DocumentID     string
	ProjectID      string
	SpaceID        string
	OwnerUserID    *string
	EditorialState string
	Approved       *int64
	Review         *int64
	DraftVersion   string
	Title          string
	Description    string
	ExtractedText  string
	Audience       string
	UpdatedAt      time.Time
}

// fileTypeLabelTokens returns human-friendly searchable labels for common file
// extensions and media types without performing server-side content extraction.
func fileTypeLabelTokens(ext, mediaType string) string {
	normExt := strings.ToLower(strings.TrimPrefix(strings.TrimSpace(ext), "."))
	normMedia := strings.ToLower(strings.TrimSpace(mediaType))
	switch normExt {
	case "pdf":
		return "pdf"
	case "doc", "docx", "rtf", "odt":
		return "word document"
	case "xls", "xlsx", "ods":
		return "excel spreadsheet"
	case "csv":
		return "excel spreadsheet csv"
	case "ppt", "pptx", "key", "odp":
		return "powerpoint presentation"
	case "png", "jpg", "jpeg", "webp", "gif", "svg", "bmp", "tif", "tiff", "avif":
		return "image"
	case "txt", "log", "json", "yaml", "yml", "toml", "ini", "conf", "xml", "html", "css", "js", "ts", "sql":
		return "text"
	case "md", "markdown":
		return "markdown text"
	case "zip", "tar", "gz", "tgz", "7z", "rar":
		return "archive"
	case "xmind", "mm":
		return "mindmap"
	case "vsdx", "drawio":
		return "diagram"
	}
	if strings.HasPrefix(normMedia, "image/") {
		return "image"
	}
	if strings.HasPrefix(normMedia, "text/") {
		return "text"
	}
	if normMedia == "application/pdf" {
		return "pdf"
	}
	return ""
}

// NormalizeFileSearchText joins original filename, description, normalized
// extension tokens and a file-type label into one searchable body string.
func NormalizeFileSearchText(originalFilename, description, extension, mediaType string) string {
	parts := make([]string, 0, 5)
	add := func(s string) {
		trimmed := strings.TrimSpace(s)
		if trimmed != "" {
			parts = append(parts, trimmed)
		}
	}
	add(originalFilename)
	add(description)
	normExt := strings.ToLower(strings.TrimSpace(extension))
	if normExt != "" {
		if !strings.HasPrefix(normExt, ".") {
			normExt = "." + normExt
		}
		add(normExt)
		add(strings.TrimPrefix(normExt, "."))
	}
	add(fileTypeLabelTokens(extension, mediaType))
	return strings.Join(parts, " ")
}

// NormalizeBoardSearchText joins a standalone board's plain-text description
// and extracted diagram text into one searchable body string.
func NormalizeBoardSearchText(description, extractedText string) string {
	parts := make([]string, 0, 2)
	if trimmed := strings.TrimSpace(description); trimmed != "" {
		parts = append(parts, trimmed)
	}
	if trimmed := strings.TrimSpace(extractedText); trimmed != "" {
		parts = append(parts, trimmed)
	}
	return strings.Join(parts, " ")
}

// BuildAdminFileDocument projects one active file document as a single
// language-independent ("und") admin search entry.
func BuildAdminFileDocument(row FileTruthRow) (AdminDocument, error) {
	title := strings.TrimSpace(row.Title)
	if title == "" {
		title = strings.TrimSpace(row.OriginalFilename)
	}
	if title == "" {
		title = row.DocumentID
	}
	return AdminDocument{
		Schema:             "search-projection",
		Version:            1,
		Projection:         "admin",
		DocumentKey:        DocumentKeyFormat(row.ProjectID, row.DocumentID, "und"),
		IndexID:            IndexKeyFormat(row.ProjectID, row.DocumentID, "und"),
		Kind:               "document",
		DocumentKind:       "file",
		FileExtension:      strings.TrimSpace(row.Extension),
		OriginalFilename:   strings.TrimSpace(row.OriginalFilename),
		MediaType:          strings.TrimSpace(row.MediaType),
		ProjectID:          row.ProjectID,
		SpaceID:            row.SpaceID,
		DocumentID:         row.DocumentID,
		Locale:             "und",
		EditorialState:     row.EditorialState,
		WorkingCopyVersion: row.MetadataVersion,
		ApprovedRevision:   row.Approved,
		ReviewRevision:     row.Review,
		Title:              title,
		BodyText:           NormalizeFileSearchText(row.OriginalFilename, row.Description, row.Extension, row.MediaType),
		Audience:           row.Audience,
		OwnerUserID:        row.OwnerUserID,
		UpdatedAt:          FormatTime(row.UpdatedAt),
	}, nil
}

// BuildAdminBoardDocument projects one active standalone board document as a
// single language-independent ("und") admin search entry.
func BuildAdminBoardDocument(row BoardTruthRow) (AdminDocument, error) {
	title := strings.TrimSpace(row.Title)
	if title == "" {
		title = row.DocumentID
	}
	return AdminDocument{
		Schema:             "search-projection",
		Version:            1,
		Projection:         "admin",
		DocumentKey:        DocumentKeyFormat(row.ProjectID, row.DocumentID, "und"),
		IndexID:            IndexKeyFormat(row.ProjectID, row.DocumentID, "und"),
		Kind:               "document",
		DocumentKind:       "board",
		ProjectID:          row.ProjectID,
		SpaceID:            row.SpaceID,
		DocumentID:         row.DocumentID,
		Locale:             "und",
		EditorialState:     row.EditorialState,
		WorkingCopyVersion: row.DraftVersion,
		ApprovedRevision:   row.Approved,
		ReviewRevision:     row.Review,
		Title:              title,
		BodyText:           NormalizeBoardSearchText(row.Description, row.ExtractedText),
		Audience:           row.Audience,
		OwnerUserID:        row.OwnerUserID,
		UpdatedAt:          FormatTime(row.UpdatedAt),
	}, nil
}
