package core

import (
	"context"
	"errors"
	"testing"

	"github.com/jacktea/DocFabric/backend/internal/coreapi"
)

// The interface assertion in core.go is the compile-time check; this proves
// the runtime behavior of the skeleton: every operation reports the honest
// business gap instead of a fabricated response.
func TestOperationsReportNotImplemented(t *testing.T) {
	api := New()
	operations := []struct {
		name string
		call func() error
	}{
		{"GetDocument", func() error {
			_, err := api.GetDocument(context.Background(), coreapi.GetDocumentRequestObject{DocumentId: "d"})
			return err
		}},
		{"SaveWorkingCopy", func() error {
			_, err := api.SaveWorkingCopy(context.Background(), coreapi.SaveWorkingCopyRequestObject{DocumentId: "d"})
			return err
		}},
		{"ListProjects", func() error {
			_, err := api.ListProjects(context.Background(), coreapi.ListProjectsRequestObject{})
			return err
		}},
		{"CreateDocument", func() error {
			_, err := api.CreateDocument(context.Background(), coreapi.CreateDocumentRequestObject{SpaceId: "s"})
			return err
		}},
		{"SearchProject", func() error {
			_, err := api.SearchProject(context.Background(), coreapi.SearchProjectRequestObject{ProjectId: "p"})
			return err
		}},
		{"StreamProjectAiAuthoring", func() error {
			_, err := api.StreamProjectAiAuthoring(context.Background(), coreapi.StreamProjectAiAuthoringRequestObject{ProjectId: "p"})
			return err
		}},
		{"TranslateDocumentVariant", func() error {
			_, err := api.TranslateDocumentVariant(context.Background(), coreapi.TranslateDocumentVariantRequestObject{DocumentId: "d"})
			return err
		}},
		{"ApplyAiJob", func() error {
			_, err := api.ApplyAiJob(context.Background(), coreapi.ApplyAiJobRequestObject{JobId: "j"})
			return err
		}},
	}
	for _, op := range operations {
		if err := op.call(); !errors.Is(err, ErrNotImplemented) {
			t.Errorf("%s returned %v, want ErrNotImplemented", op.name, err)
		}
	}
}
