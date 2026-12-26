.PHONY: start

VENV := .venv

start: .env $(VENV)/.deps backend/node_modules/.deps
	$(VENV)/bin/pytest -q tests_plugins/
	cd backend && CI=1 npm run test:unit

.env:
	cp .env.example .env

$(VENV)/.deps: requirements-dev.txt
	[ -x $(VENV)/bin/python ] || python3 -m venv $(VENV)
	$(VENV)/bin/pip install --no-cache-dir -q -r requirements-dev.txt
	touch $@

backend/node_modules/.deps: backend/package.json
	cd backend && CI=1 npm_config_cache=$(CURDIR)/.npm-cache npm_config_update_notifier=false npm install --no-audit --no-fund
	touch $@
