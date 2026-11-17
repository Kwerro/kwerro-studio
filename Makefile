# SPDX-License-Identifier: GPL-3.0-or-later
#
# Convenience wrapper around the pnpm scripts. Run `make help` for the list.
# Every target is also available as `pnpm <script>` for Windows users without make.

.DEFAULT_GOAL := help
SHELL := /bin/sh

# Some hosts (e.g. editor extension terminals) export ELECTRON_RUN_AS_NODE,
# which makes Electron start as plain Node instead of launching the app.
unexport ELECTRON_RUN_AS_NODE

PNPM ?= pnpm

.PHONY: help install dev build typecheck lint lint-fix format format-check test test-watch \
        test-integration \
        e2e check licenses notices package package-dir dmg-arm64 clean distclean

help: ## Show this help
	@awk 'BEGIN {FS = ":.*##"; printf "Burrowly make targets:\n\n"} \
	  /^[a-zA-Z0-9_-]+:.*##/ { printf "  \033[36m%-14s\033[0m %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

install: ## Install dependencies (requires Node 22.12+ and pnpm via corepack)
	$(PNPM) install

dev: ## Run the desktop app with hot reload
	$(PNPM) dev

build: ## Build main, preload and renderer bundles into apps/desktop/out
	$(PNPM) build

typecheck: ## Type-check every package with tsc --noEmit
	$(PNPM) typecheck

lint: ## Run ESLint and the SPDX header check
	$(PNPM) lint

lint-fix: ## Run ESLint with --fix
	$(PNPM) lint:fix

format: ## Format all files with Prettier
	$(PNPM) format

format-check: ## Check formatting without writing
	$(PNPM) format:check

test: ## Run unit tests (Vitest)
	$(PNPM) test

test-watch: ## Run unit tests in watch mode
	$(PNPM) test:watch

test-integration: ## Run integration tests against a real mongod (downloaded on first use)
	$(PNPM) test:integration

e2e: build ## Build, then run Playwright E2E tests against the Electron app
	$(PNPM) test:e2e

check: ## Everything CI runs before building: format, lint, typecheck, tests, licenses
	$(PNPM) check

licenses: ## Fail on dependencies with disallowed licenses
	$(PNPM) licenses:check

notices: ## Regenerate THIRD_PARTY_NOTICES.md
	$(PNPM) licenses:notices

package: ## Build installers for the current OS into apps/desktop/release
	$(PNPM) package

package-dir: ## Build an unpacked app for the current OS (fast, for smoke tests)
	$(PNPM) package:dir

# Signed ad hoc (identity "-"), which an Apple Silicon Mac needs to run it at all. The hardened
# runtime is off because, with an ad-hoc signature, it stops the app loading its Electron
# framework ("different Team IDs"). Releases are signed and notarized by CI instead.
dmg-arm64: ## Build an Apple Silicon DMG to try on this Mac (ad-hoc signed, not notarized)
	rm -rf apps/desktop/release
	cd apps/desktop && $(PNPM) build
	cd apps/desktop && $(PNPM) native:stage --arch arm64
	cd apps/desktop && $(PNPM) exec electron-builder --mac dmg --arm64 --publish never \
	  -c.mac.identity=- -c.mac.hardenedRuntime=false
	@echo "Built $$(ls apps/desktop/release/*/*-mac-arm64.dmg)"

clean: ## Remove build and test output
	rm -rf apps/desktop/out apps/desktop/release apps/desktop/test-results \
	  apps/desktop/playwright-report coverage

distclean: clean ## Also remove all node_modules
	rm -rf node_modules apps/*/node_modules packages/*/node_modules
