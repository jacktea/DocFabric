package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
)

const (
	exitOK         = 0
	exitRuntime    = 1
	exitUsage      = 2
	exitValidation = 3
	exitAuth       = 4
	exitConflict   = 5
	exitTimeout    = 6
)

type usageError struct{ message string }

func (e *usageError) Error() string { return e.message }

func usageErrorf(format string, args ...any) error {
	return &usageError{message: fmt.Sprintf(format, args...)}
}

type validationError struct {
	message     string
	diagnostics []Diagnostic
	details     map[string]any
}

func (e *validationError) Error() string { return e.message }

type exitError struct {
	code int
	err  error
}

func (e *exitError) Error() string { return e.err.Error() }
func (e *exitError) Unwrap() error { return e.err }

func exitWith(code int, err error) error {
	return &exitError{code: code, err: err}
}

// Diagnostic mirrors the OpenAPI definition validation diagnostic shape.
type Diagnostic struct {
	Severity string `json:"severity"`
	Path     string `json:"path"`
	Message  string `json:"message"`
	Blocking bool   `json:"blocking,omitempty"`
	Line     int    `json:"line,omitempty"`
	Column   int    `json:"column,omitempty"`
}

func ExitCode(err error) int {
	if err == nil {
		return exitOK
	}
	var ee *exitError
	if errors.As(err, &ee) {
		return ee.code
	}
	var ve *validationError
	if errors.As(err, &ve) {
		return exitValidation
	}
	var ue *usageError
	if errors.As(err, &ue) {
		return exitUsage
	}
	var apiErr *APIError
	if errors.As(err, &apiErr) {
		switch apiErr.Status {
		case 401, 403:
			return exitAuth
		case 409, 410, 412, 428:
			return exitConflict
		case 422:
			return exitValidation
		default:
			return exitRuntime
		}
	}
	if errors.Is(err, context.DeadlineExceeded) {
		return exitTimeout
	}
	return exitRuntime
}

// ErrorObject returns a JSON-safe error representation. It never includes
// request headers or token material.
func ErrorObject(err error) map[string]any {
	object := map[string]any{
		"code":    "RUNTIME_ERROR",
		"message": err.Error(),
		"status":  0,
	}
	var apiErr *APIError
	if errors.As(err, &apiErr) {
		object["code"] = apiErr.Code
		object["message"] = apiErr.Message
		object["status"] = apiErr.Status
		if apiErr.TraceID != "" {
			object["traceId"] = apiErr.TraceID
		}
		if len(apiErr.Details) > 0 {
			object["details"] = apiErr.Details
		}
		if len(apiErr.FieldErrors) > 0 {
			object["fieldErrors"] = apiErr.FieldErrors
		}
		return object
	}
	var ve *validationError
	if errors.As(err, &ve) {
		object["code"] = "VALIDATION_REJECTED"
		object["status"] = 422
		if len(ve.details) > 0 {
			object["details"] = ve.details
		} else {
			object["details"] = map[string]any{"diagnostics": ve.diagnostics}
		}
		return object
	}
	var ue *usageError
	if errors.As(err, &ue) {
		object["code"] = "USAGE_ERROR"
		return object
	}
	return object
}

// Printer keeps human progress on stderr-safe paths and emits exactly one JSON
// document when --json is set.
type Printer struct {
	JSON  bool
	Quiet bool
	Out   io.Writer
	Err   io.Writer
}

func (p *Printer) Info(format string, args ...any) {
	if p.JSON || p.Quiet {
		return
	}
	fmt.Fprintf(p.Out, format+"\n", args...)
}

func (p *Printer) Warn(format string, args ...any) {
	fmt.Fprintf(p.Err, "warning: "+format+"\n", args...)
}

func (p *Printer) JSONResult(value any) error {
	encoder := json.NewEncoder(p.Out)
	encoder.SetEscapeHTML(false)
	return encoder.Encode(value)
}
