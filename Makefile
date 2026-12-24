.PHONY: build dist test coverage check lint install

build:
	pnpm run build

dist:
	pnpm run dist

test:
	pnpm run typecheck
	pnpm run test $(TEST_ARGS)

coverage:
	pnpm run test --coverage $(TEST_ARGS)

check:
	pnpm run check

lint:
	pnpm run typecheck
	pnpm run lint

install: dist
	@node scripts/install-extension.mjs

bench:
	node scripts/bench.mjs $(BENCH_ARGS)

bench-check:
	node scripts/bench.mjs --check $(BENCH_ARGS)

bench-list:
	node scripts/bench.mjs --list

.PHONY: clean
clean:
	@for artifact in ./build ./dist; do \
	  if test -L "$$artifact" || { test -e "$$artifact" && ! test -d "$$artifact"; }; then \
	    printf '%s\n' "make clean: $$artifact must be a local build directory" >&2; exit 1; \
	  fi; \
	done
	rm -rf -- ./build ./dist
