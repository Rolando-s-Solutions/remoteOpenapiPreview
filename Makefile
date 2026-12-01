.PHONY: install compile watch clean package

install:
	npm install

compile:
	npm run compile

watch:
	npm run watch

clean:
	rm -rf dist *.vsix

package: compile
	npx @vscode/vsce package --allow-missing-repository
