#!/usr/bin/env python3
"""Fabrique un EPUB valide pour l'E2E — titre volontairement sale pour tester la normalisation."""
import zipfile, os, sys

out = sys.argv[1] if len(sys.argv) > 1 else "/tmp/fixture.epub"

container = """<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>
"""

opf = """<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>dune - tome 3   les enfants de dune (French Edition)</dc:title>
    <dc:creator>frank herbert</dc:creator>
    <dc:language>fr</dc:language>
    <dc:identifier id="bookid">urn:isbn:9782266320481</dc:identifier>
    <dc:publisher>Robert Laffont</dc:publisher>
    <dc:date>2020-09-24</dc:date>
    <meta name="cover" content="cover-img"/>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="chap1" href="chap1.xhtml" media-type="application/xhtml+xml"/>
    <item id="cover-img" href="cover.jpg" media-type="image/jpeg" properties="cover-image"/>
  </manifest>
  <spine>
    <itemref idref="chap1"/>
  </spine>
</package>
"""

nav = """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>Sommaire</title></head>
<body><nav epub:type="toc"><ol><li><a href="chap1.xhtml">Chapitre 1</a></li></ol></nav></body>
</html>
"""

chap = """<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml">
<head><title>Chapitre 1</title></head>
<body><h1>Chapitre 1</h1><p>Le désert de Dune s'étendait à perte de vue.</p></body>
</html>
"""

# PNG 1x1 minimal, suffisant comme couverture
import base64
cover = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=="
)

if os.path.exists(out):
    os.remove(out)

with zipfile.ZipFile(out, "w") as z:
    # mimetype DOIT être la première entrée et non compressé
    z.writestr(zipfile.ZipInfo("mimetype"), "application/epub+zip", compress_type=zipfile.ZIP_STORED)
    z.writestr("META-INF/container.xml", container, compress_type=zipfile.ZIP_DEFLATED)
    z.writestr("OEBPS/content.opf", opf, compress_type=zipfile.ZIP_DEFLATED)
    z.writestr("OEBPS/nav.xhtml", nav, compress_type=zipfile.ZIP_DEFLATED)
    z.writestr("OEBPS/chap1.xhtml", chap, compress_type=zipfile.ZIP_DEFLATED)
    z.writestr("OEBPS/cover.png", cover, compress_type=zipfile.ZIP_DEFLATED)

print(f"EPUB écrit : {out} ({os.path.getsize(out)} octets)")
with zipfile.ZipFile(out) as z:
    first = z.infolist()[0]
    print(f"première entrée : {first.filename} (compress_type={first.compress_type})")
