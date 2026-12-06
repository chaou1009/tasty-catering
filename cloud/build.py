"""Build cloud/index.html from the main app (../index.html) + shim.js.
Run after every change to index.html:  python3 cloud/build.py
config.js is loaded as a separate file so you can edit it without rebuilding."""
import pathlib
here=pathlib.Path(__file__).parent
app=(here.parent/'index.html').read_text(encoding='utf-8')
shim=(here/'shim.js').read_text(encoding='utf-8')
head=('<!doctype html>\n<html lang="zh">\n<head>\n<meta charset="utf-8">\n'
 '<meta name="viewport" content="width=device-width,initial-scale=1">\n'
 '<script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.min.js"></script>\n'
 '<script src="config.js"></script>\n')
i=app.index('<script>')
out=head+'<script>\n'+shim+'\n</script>\n'+app[:i]+app[i:]+'\n'
(here/'index.html').write_text(out,encoding='utf-8')
print('wrote',here/'index.html',len(out))
