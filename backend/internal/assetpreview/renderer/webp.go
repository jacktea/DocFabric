package renderer

import (
	"bytes"
	"errors"
	"io"

	"golang.org/x/image/riff"
	"golang.org/x/image/vp8"
	"golang.org/x/image/vp8l"
)

var invalidWebP = errors.New("invalid WebP frame")

// Extended WebP DecodeConfig reports the canvas before inspecting the coded
// frame. Verify that frame too, before letting Decode allocate its pixels.
func checkWebPFrame(data []byte, width, height int) (animated bool, err error) {
	_, reader, err := riff.NewReader(bytes.NewReader(data))
	if err != nil {
		return false, err
	}
	for {
		kind, length, chunk, err := reader.Next()
		if err != nil {
			return false, err
		}
		switch string(kind[:]) {
		case "VP8X":
			var flags [1]byte
			if _, err := io.ReadFull(chunk, flags[:]); err != nil {
				return false, err
			}
			if flags[0]&0x02 != 0 {
				return true, nil
			}
		case "VP8 ":
			decoder := vp8.NewDecoder()
			decoder.Init(chunk, int(length))
			header, err := decoder.DecodeFrameHeader()
			if err != nil || header.Width != width || header.Height != height {
				return false, invalidWebP
			}
			return false, nil
		case "VP8L":
			cfg, err := vp8l.DecodeConfig(chunk)
			if err != nil || cfg.Width != width || cfg.Height != height {
				return false, invalidWebP
			}
			return false, nil
		}
	}
}
