"""Build standalone/index.html from the main app (../index.html) plus shim.js.
Run after every change to index.html:  python3 standalone/build.py"""
import pathlib
here=pathlib.Path(__file__).parent
app=(here.parent/'index.html').read_text(encoding='utf-8')
shim=(here/'shim.js').read_text(encoding='utf-8')
head='<!doctype html>\n<html lang="zh">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width,initial-scale=1">\n'
i=app.index('<script>')
out=head+'<script>\n'+shim+'\n</script>\n'+app[:i].replace('<style>','<style>',1)+app[i:]+'\n'
(here/'index.html').write_text(out,encoding='utf-8')
print('wrote',here/'index.html',len(out))
