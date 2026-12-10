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
		// P9-T011 declares Phase 9 stage 2 cross-entity generation; P9-T012/
		// P9-T013 own the engine and runtime. The skeleton must stay honest.
		{"GenerateProjectFaqDrafts", func() error {
			_, err := api.GenerateProjectFaqDrafts(context.Background(), coreapi.GenerateProjectFaqDraftsRequestObject{ProjectId: "p"})
			return err
		}},
		{"CommitAiFaqDraftsJob", func() error {
			_, err := api.CommitAiFaqDraftsJob(context.Background(), coreapi.CommitAiFaqDraftsJobRequestObject{JobId: "j"})
			return err
		}},
		{"GenerateApiDefinitionGuide", func() error {
			_, err := api.GenerateApiDefinitionGuide(context.Background(), coreapi.GenerateApiDefinitionGuideRequestObject{ApiDefinitionId: "a", Revision: 1})
			return err
		}},
		{"CommitAiApiGuideJob", func() error {
			_, err := api.CommitAiApiGuideJob(context.Background(), coreapi.CommitAiApiGuideJobRequestObject{JobId: "j"})
			return err
		}},
		// P2-T103 declared the export contract and its storage; P2-T106 owns the
		// execution pipeline. This list exercises the no-database skeleton, where
		// every operation still reports the gap instead of streaming an empty
		// artifact or fabricating a job that no Worker consumes.
		{"ExportDocument", func() error {
			_, err := api.ExportDocument(context.Background(), coreapi.ExportDocumentRequestObject{DocumentId: "d"})
			return err
		}},
		{"CreateDocumentExportJob", func() error {
			_, err := api.CreateDocumentExportJob(context.Background(), coreapi.CreateDocumentExportJobRequestObject{DocumentId: "d"})
			return err
		}},
		{"CreateSpaceExportJob", func() error {
			_, err := api.CreateSpaceExportJob(context.Background(), coreapi.CreateSpaceExportJobRequestObject{SpaceId: "s"})
			return err
		}},
		{"ListProjectTransferJobs", func() error {
			_, err := api.ListProjectTransferJobs(context.Background(), coreapi.ListProjectTransferJobsRequestObject{ProjectId: "p"})
			return err
		}},
		{"GetTransferJob", func() error {
			_, err := api.GetTransferJob(context.Background(), coreapi.GetTransferJobRequestObject{JobId: "j"})
			return err
		}},
		{"CancelTransferJob", func() error {
			_, err := api.CancelTransferJob(context.Background(), coreapi.CancelTransferJobRequestObject{JobId: "j"})
			return err
		}},
		{"GetTransferJobArtifact", func() error {
			_, err := api.GetTransferJobArtifact(context.Background(), coreapi.GetTransferJobArtifactRequestObject{JobId: "j"})
			return err
		}},
		// 0.90.0 adds the terminal-record deletion; the real handler is
		// exercised against the live stack by the transfer integration suite.
		{"DeleteTransferJob", func() error {
			_, err := api.DeleteTransferJob(context.Background(), coreapi.DeleteTransferJobRequestObject{JobId: "j"})
			return err
		}},
		// P2-T109 froze the four stage-2 import operations in OpenAPI 0.89.0.
		// The parsers, staging, Asset deduplication and If-Match draft write are
		// P2-T110/P2-T111, so the skeleton reports the same honest gap.
		{"PreviewSpaceImport", func() error {
			_, err := api.PreviewSpaceImport(context.Background(), coreapi.PreviewSpaceImportRequestObject{SpaceId: "s"})
			return err
		}},
		{"CommitSpaceImport", func() error {
			_, err := api.CommitSpaceImport(context.Background(), coreapi.CommitSpaceImportRequestObject{SpaceId: "s"})
			return err
		}},
		{"PreviewDocumentImport", func() error {
			_, err := api.PreviewDocumentImport(context.Background(), coreapi.PreviewDocumentImportRequestObject{DocumentId: "d"})
			return err
		}},
		{"ApplyDocumentImport", func() error {
			_, err := api.ApplyDocumentImport(context.Background(), coreapi.ApplyDocumentImportRequestObject{DocumentId: "d"})
			return err
		}},
		{"FindMissingMermaidRenders", func() error {
			_, err := api.FindMissingMermaidRenders(context.Background(), coreapi.FindMissingMermaidRendersRequestObject{ProjectId: "p"})
			return err
		}},
		{"PutMermaidRenderCache", func() error {
			_, err := api.PutMermaidRenderCache(context.Background(), coreapi.PutMermaidRenderCacheRequestObject{ProjectId: "p"})
			return err
		}},
		// P2-T115 declares the 12 Document annotation, @mention and inbox operations
		// in OpenAPI 0.92.0; full business runtime handlers belong to P2-T116.
		{"ListDocumentAnnotationThreads", func() error {
			_, err := api.ListDocumentAnnotationThreads(context.Background(), coreapi.ListDocumentAnnotationThreadsRequestObject{DocumentId: "d"})
			return err
		}},
		{"CreateDocumentAnnotationThread", func() error {
			_, err := api.CreateDocumentAnnotationThread(context.Background(), coreapi.CreateDocumentAnnotationThreadRequestObject{DocumentId: "d"})
			return err
		}},
		{"GetDocumentAnnotationThread", func() error {
			_, err := api.GetDocumentAnnotationThread(context.Background(), coreapi.GetDocumentAnnotationThreadRequestObject{DocumentId: "d", ThreadId: "at_1"})
			return err
		}},
		{"DeleteDocumentAnnotationThread", func() error {
			_, err := api.DeleteDocumentAnnotationThread(context.Background(), coreapi.DeleteDocumentAnnotationThreadRequestObject{DocumentId: "d", ThreadId: "at_1"})
			return err
		}},
		{"CreateDocumentAnnotationComment", func() error {
			_, err := api.CreateDocumentAnnotationComment(context.Background(), coreapi.CreateDocumentAnnotationCommentRequestObject{DocumentId: "d", ThreadId: "at_1"})
			return err
		}},
		{"UpdateDocumentAnnotationComment", func() error {
			_, err := api.UpdateDocumentAnnotationComment(context.Background(), coreapi.UpdateDocumentAnnotationCommentRequestObject{DocumentId: "d", ThreadId: "at_1", CommentId: "ac_1"})
			return err
		}},
		{"DeleteDocumentAnnotationComment", func() error {
			_, err := api.DeleteDocumentAnnotationComment(context.Background(), coreapi.DeleteDocumentAnnotationCommentRequestObject{DocumentId: "d", ThreadId: "at_1", CommentId: "ac_1"})
			return err
		}},
		{"ResolveDocumentAnnotationThread", func() error {
			_, err := api.ResolveDocumentAnnotationThread(context.Background(), coreapi.ResolveDocumentAnnotationThreadRequestObject{DocumentId: "d", ThreadId: "at_1"})
			return err
		}},
		{"ReopenDocumentAnnotationThread", func() error {
			_, err := api.ReopenDocumentAnnotationThread(context.Background(), coreapi.ReopenDocumentAnnotationThreadRequestObject{DocumentId: "d", ThreadId: "at_1"})
			return err
		}},
		{"ListDocumentAnnotationMentionCandidates", func() error {
			_, err := api.ListDocumentAnnotationMentionCandidates(context.Background(), coreapi.ListDocumentAnnotationMentionCandidatesRequestObject{DocumentId: "d"})
			return err
		}},
		{"ListProjectAnnotationInbox", func() error {
			_, err := api.ListProjectAnnotationInbox(context.Background(), coreapi.ListProjectAnnotationInboxRequestObject{ProjectId: "p"})
			return err
		}},
		{"MarkProjectAnnotationInboxRead", func() error {
			_, err := api.MarkProjectAnnotationInboxRead(context.Background(), coreapi.MarkProjectAnnotationInboxReadRequestObject{ProjectId: "p"})
			return err
		}},
		// P3-T044 declares the 6 Site distribution settings & redirect operations
		// in OpenAPI 0.96.0; full business runtime handlers belong to P3-T045.
		{"GetSiteDistributionSettings", func() error {
			_, err := api.GetSiteDistributionSettings(context.Background(), coreapi.GetSiteDistributionSettingsRequestObject{SiteId: "s"})
			return err
		}},
		{"ReplaceSiteDistributionSettings", func() error {
			_, err := api.ReplaceSiteDistributionSettings(context.Background(), coreapi.ReplaceSiteDistributionSettingsRequestObject{SiteId: "s"})
			return err
		}},
		{"ListSiteRedirects", func() error {
			_, err := api.ListSiteRedirects(context.Background(), coreapi.ListSiteRedirectsRequestObject{SiteId: "s"})
			return err
		}},
		{"CreateSiteRedirect", func() error {
			_, err := api.CreateSiteRedirect(context.Background(), coreapi.CreateSiteRedirectRequestObject{SiteId: "s"})
			return err
		}},
		{"UpdateSiteRedirect", func() error {
			_, err := api.UpdateSiteRedirect(context.Background(), coreapi.UpdateSiteRedirectRequestObject{SiteId: "s", RedirectId: "red_1"})
			return err
		}},
		{"DeleteSiteRedirect", func() error {
			_, err := api.DeleteSiteRedirect(context.Background(), coreapi.DeleteSiteRedirectRequestObject{SiteId: "s", RedirectId: "red_1"})
			return err
		}},
	}
	for _, op := range operations {
		if err := op.call(); !errors.Is(err, ErrNotImplemented) {
			t.Errorf("%s returned %v, want ErrNotImplemented", op.name, err)
		}
	}
}
