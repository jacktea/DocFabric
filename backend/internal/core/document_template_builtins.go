package core

import (
	"encoding/json"
	"time"
)

// Built-in read-only document template seeds (ADR-079 D1 / Addendum #1).
// They never materialize rows in document_templates; every project sees the
// same four deterministic KDoc V1 documents addressed by reserved builtin_*
// identifiers that satisfy the core_id pattern.
const (
	builtinPRDID          = "builtin_prd"
	builtinSOPID          = "builtin_sop"
	builtinPostmortemID   = "builtin_postmortem"
	builtinReleaseNotesID = "builtin_release_notes"
)

var builtinTemplateTimestamp = time.Date(2026, 12, 20, 0, 0, 0, 0, time.UTC)

type builtinTemplateSpec struct {
	ID           string
	Name         string
	Description  string
	Category     string
	Locale       string
	Audience     string
	TitlePattern string
	Body         func() map[string]any
}

func builtinTemplateSpecs() []builtinTemplateSpec {
	return []builtinTemplateSpec{
		{
			ID:           builtinPRDID,
			Name:         "Product Requirements",
			Description:  "Structured PRD template",
			Category:     "prd",
			Locale:       "en-US",
			Audience:     "Internal",
			TitlePattern: "PRD — {title}",
			Body:         builtinPRDBody,
		},
		{
			ID:           builtinSOPID,
			Name:         "Standard Operating Procedure",
			Description:  "Structured SOP template",
			Category:     "sop",
			Locale:       "en-US",
			Audience:     "Internal",
			TitlePattern: "SOP — {title}",
			Body:         builtinSOPBody,
		},
		{
			ID:           builtinPostmortemID,
			Name:         "Incident Postmortem",
			Description:  "Structured incident postmortem template",
			Category:     "postmortem",
			Locale:       "en-US",
			Audience:     "Internal",
			TitlePattern: "Postmortem — {title}",
			Body:         builtinPostmortemBody,
		},
		{
			ID:           builtinReleaseNotesID,
			Name:         "Release Notes",
			Description:  "Structured release notes template",
			Category:     "release_notes",
			Locale:       "en-US",
			Audience:     "Internal",
			TitlePattern: "Release — {title}",
			Body:         builtinReleaseNotesBody,
		},
	}
}

func findBuiltinTemplate(id string) (builtinTemplateSpec, bool) {
	for _, spec := range builtinTemplateSpecs() {
		if spec.ID == id {
			return spec, true
		}
	}
	return builtinTemplateSpec{}, false
}

func isBuiltinTemplateID(id string) bool {
	_, ok := findBuiltinTemplate(id)
	return ok
}

func kdocDocument(content ...any) map[string]any {
	raw, err := json.Marshal(map[string]any{
		"schema":  "kdoc",
		"version": 1,
		"type":    "document",
		"content": content,
	})
	if err != nil {
		panic(err)
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		panic(err)
	}
	return out
}

func kdocText(text string) map[string]any {
	return map[string]any{"type": "text", "text": text}
}

func kdocParagraph(id, text string) map[string]any {
	return map[string]any{
		"type":    "paragraph",
		"id":      id,
		"content": []any{kdocText(text)},
	}
}

func kdocHeading(id, text string, level int) map[string]any {
	return map[string]any{
		"type":    "heading",
		"id":      id,
		"attrs":   map[string]any{"level": level},
		"content": []any{kdocText(text)},
	}
}

func kdocListItems(prefix string, texts ...string) []any {
	items := make([]any, 0, len(texts))
	for i, text := range texts {
		items = append(items, map[string]any{
			"type": "listItem",
			"id":   prefix + "_li_" + shortDigits(i+1),
			"content": []any{
				kdocParagraph(prefix+"_p_"+shortDigits(i+1), text),
			},
		})
	}
	return items
}

func shortDigits(n int) string {
	if n < 10 {
		return string(rune('0' + n))
	}
	return string(rune('0'+n/10)) + string(rune('0'+n%10))
}

func kdocBulletList(id, prefix string, texts ...string) map[string]any {
	return map[string]any{
		"type":    "bulletList",
		"id":      id,
		"content": kdocListItems(prefix, texts...),
	}
}

func kdocOrderedList(id, prefix string, texts ...string) map[string]any {
	return map[string]any{
		"type":    "orderedList",
		"id":      id,
		"attrs":   map[string]any{"start": 1},
		"content": kdocListItems(prefix, texts...),
	}
}

func kdocTaskList(id, prefix string, items ...string) map[string]any {
	content := make([]any, 0, len(items))
	for i, text := range items {
		n := shortDigits(i + 1)
		content = append(content, map[string]any{
			"type":  "taskItem",
			"id":    prefix + "_ti_" + n,
			"attrs": map[string]any{"checked": false},
			"content": []any{
				kdocParagraph(prefix+"_tp_"+n, text),
			},
		})
	}
	return map[string]any{
		"type":    "taskList",
		"id":      id,
		"content": content,
	}
}

func kdocCallout(id, kind, text string) map[string]any {
	return map[string]any{
		"type":    "callout",
		"id":      id,
		"attrs":   map[string]any{"kind": kind},
		"content": []any{kdocParagraph(id+"_p", text)},
	}
}

func kdocTable(id, prefix string, header []string, rows [][]string) map[string]any {
	buildRow := func(rowID string, cells []string, asHeader bool) map[string]any {
		cellNodes := make([]any, 0, len(cells))
		for i, text := range cells {
			nodeType := "tableCell"
			if asHeader {
				nodeType = "tableHeader"
			}
			cellNodes = append(cellNodes, map[string]any{
				"type": nodeType,
				"id":   prefix + "_" + rowID + "_c" + shortDigits(i+1),
				"content": []any{
					kdocParagraph(prefix+"_"+rowID+"_p"+shortDigits(i+1), text),
				},
			})
		}
		return map[string]any{
			"type":    "tableRow",
			"id":      prefix + "_" + rowID,
			"content": cellNodes,
		}
	}
	tableRows := []any{buildRow("r0", header, true)}
	for i, row := range rows {
		tableRows = append(tableRows, buildRow("r"+shortDigits(i+1), row, false))
	}
	return map[string]any{
		"type":    "table",
		"id":      id,
		"attrs":   map[string]any{"borderStyle": "solid", "borderWidth": 1},
		"content": tableRows,
	}
}

func builtinPRDBody() map[string]any {
	return kdocDocument(
		kdocHeading("prd_h1", "Product Requirements", 1),
		kdocParagraph("prd_p1", "Summarize the product problem, target users and expected outcome."),
		kdocHeading("prd_h2_goals", "Goals and Non-goals", 2),
		kdocBulletList("prd_list_goals", "prd_goal",
			"Goal: describe the measurable user or business outcome.",
			"Non-goal: describe what is explicitly out of scope."),
		kdocHeading("prd_h2_scope", "Scope and Priorities", 2),
		kdocTable("prd_table_scope", "prd_scope",
			[]string{"Priority", "Requirement", "Acceptance Criteria"},
			[][]string{
				{"P0", "Describe the core requirement", "State the verifiable acceptance condition"},
				{"P1", "Describe the follow-up requirement", "State the verifiable acceptance condition"},
			}),
		kdocHeading("prd_h2_delivery", "Milestones and Risks", 2),
		kdocTaskList("prd_task_delivery", "prd_task",
			"Confirm milestone owners and target dates.",
			"Record open risks, assumptions and mitigations."),
		kdocCallout("prd_callout", "info", "Review this PRD with design, engineering and go-to-market partners."),
	)
}

func builtinSOPBody() map[string]any {
	return kdocDocument(
		kdocHeading("sop_h1", "Standard Operating Procedure", 1),
		kdocParagraph("sop_p1", "State the purpose of this procedure and when it must be followed."),
		kdocHeading("sop_h2_scope", "Scope", 2),
		kdocParagraph("sop_p2", "Identify the roles, systems and situations covered by this procedure."),
		kdocHeading("sop_h2_prereq", "Prerequisites", 2),
		kdocBulletList("sop_list_prereq", "sop_prereq",
			"Confirm required access, tools and source material.",
			"Confirm the approver or owner for this procedure."),
		kdocHeading("sop_h2_steps", "Procedure Steps", 2),
		kdocOrderedList("sop_list_steps", "sop_step",
			"Prepare the workspace and verify prerequisites.",
			"Execute the primary task and record the outcome.",
			"Validate the result and notify the responsible owner."),
		kdocCallout("sop_callout", "warning", "If an unexpected error appears, stop and record the facts before escalating."),
		kdocHeading("sop_h2_checklist", "Completion Checklist", 2),
		kdocTaskList("sop_task_checklist", "sop_check",
			"All steps are complete and evidence is recorded.",
			"The owner has reviewed and accepted the result."),
	)
}

func builtinPostmortemBody() map[string]any {
	return kdocDocument(
		kdocHeading("pm_h1", "Incident Postmortem", 1),
		kdocParagraph("pm_p1", "Summarize the incident impact, detection and current status without blame."),
		kdocHeading("pm_h2_impact", "Impact", 2),
		kdocTable("pm_table_impact", "pm_impact",
			[]string{"Area", "Impact"},
			[][]string{
				{"Customers", "Describe who was affected and for how long."},
				{"Systems", "Describe degraded or unavailable capabilities."},
			}),
		kdocHeading("pm_h2_timeline", "Timeline", 2),
		kdocBulletList("pm_list_timeline", "pm_time",
			"Detection: record when the issue was detected and by what signal.",
			"Mitigation: record actions taken to restore service.",
			"Resolution: record when service was confirmed healthy."),
		kdocHeading("pm_h2_root_cause", "Root Cause", 2),
		kdocParagraph("pm_p2", "Explain the contributing factors and the conditions that allowed the failure."),
		kdocHeading("pm_h2_actions", "Follow-up Actions", 2),
		kdocTaskList("pm_task_actions", "pm_action",
			"Assign an owner and due date for each preventive action.",
			"Add monitoring or alerting coverage for the failure mode."),
		kdocCallout("pm_callout", "tip", "Focus on system improvements; keep the tone factual and blameless."),
	)
}

func builtinReleaseNotesBody() map[string]any {
	return kdocDocument(
		kdocHeading("rn_h1", "Release Notes", 1),
		kdocParagraph("rn_p1", "Version: replace with the release version. Date: replace with the release date."),
		kdocHeading("rn_h2_new", "What's New", 2),
		kdocBulletList("rn_list_new", "rn_new",
			"Describe the headline feature and user benefit.",
			"Describe additional enhancements in this release."),
		kdocHeading("rn_h2_fixes", "Fixes", 2),
		kdocBulletList("rn_list_fixes", "rn_fix",
			"Describe the resolved issue and affected workflow."),
		kdocHeading("rn_h2_upgrade", "Upgrade Notes", 2),
		kdocCallout("rn_callout", "info", "List any migration steps, compatibility notes or configuration changes."),
		kdocHeading("rn_h2_known", "Known Issues", 2),
		kdocTaskList("rn_task_known", "rn_known",
			"Document any known limitation and its workaround."),
	)
}
