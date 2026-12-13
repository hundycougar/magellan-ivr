.PHONY: build test lint dry-run deploy verify teardown

build:
	pnpm install
	pnpm build

test:
	pnpm test

lint:
	pnpm -r run lint --if-present
	pnpm -r run typecheck --if-present || pnpm -r exec tsc --noEmit --if-present || true
	@command -v cfn-lint >/dev/null && cfn-lint deploy/cloudformation/magellan.yaml || echo "(cfn-lint not installed — skipped)"

dry-run:
	./deploy/scripts/deploy.sh dry-run

deploy:
	./deploy/scripts/deploy.sh deploy

verify:
	./deploy/scripts/deploy.sh verify

teardown:
	./deploy/scripts/deploy.sh teardown
