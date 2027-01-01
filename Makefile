.PHONY: all web build dist test check run clean

VERSION ?= dev

all: build

# The page is built first because the Go binary embeds web/dist.
web:
	cd web && pnpm install --frozen-lockfile && pnpm run build

build: web
	go build -ldflags='-s -w' -o ostler .

# The archives of a release: make dist VERSION=v0.1.0. They are named after `uname -s` and `uname -m`, so
# one download command works everywhere.
dist: web
	rm -rf release && mkdir -p release/ostler
	cp LICENSE ostler.example.json release/ostler/
	set -e; for t in darwin/arm64/Darwin-arm64 darwin/amd64/Darwin-x86_64 linux/arm64/Linux-aarch64 linux/amd64/Linux-x86_64; do \
		IFS=/; set -- $$t; unset IFS; \
		CGO_ENABLED=0 GOOS=$$1 GOARCH=$$2 go build -trimpath -ldflags="-s -w -X main.version=$(VERSION)" -o release/ostler/ostler .; \
		tar -czf release/ostler-$$3.tar.gz -C release ostler; \
	done
	rm -rf release/ostler
	cd release && shasum -a 256 *.tar.gz > checksums.txt

test:
	go vet ./...
	go test -race ./...

check: test
	cd web && pnpm install --frozen-lockfile && pnpm exec tsc --noEmit && pnpm exec vp check src

run: build
	./ostler

clean:
	rm -rf ostler release web/dist/assets web/dist/index.html web/dist/favicon.svg
