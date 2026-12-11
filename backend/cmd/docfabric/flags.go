package main

import (
	"flag"
	"fmt"
	"strings"
)

// parseInterspersed parses flags and positional arguments in any order while
// still using the standard flag package's validation and help semantics.
func parseInterspersed(fs *flag.FlagSet, args []string) ([]string, error) {
	var flagArgs []string
	var positional []string
	for index := 0; index < len(args); index++ {
		arg := args[index]
		if arg == "--" {
			positional = append(positional, args[index+1:]...)
			break
		}
		if !strings.HasPrefix(arg, "-") || arg == "-" {
			positional = append(positional, arg)
			continue
		}
		flagArgs = append(flagArgs, arg)
		name, _, hasInline := splitFlag(arg)
		lookup := fs.Lookup(strings.TrimLeft(name, "-"))
		if lookup == nil || hasInline {
			continue
		}
		if boolean, ok := lookup.Value.(interface{ IsBoolFlag() bool }); ok && boolean.IsBoolFlag() {
			continue
		}
		if index+1 >= len(args) {
			return nil, fmt.Errorf("flag %s requires a value", name)
		}
		index++
		flagArgs = append(flagArgs, args[index])
	}
	if err := fs.Parse(flagArgs); err != nil {
		return nil, err
	}
	return positional, nil
}
