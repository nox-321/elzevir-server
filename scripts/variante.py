import sys, zipfile, shutil, re, os

src, out, new_title = sys.argv[1], sys.argv[2], sys.argv[3]
if os.path.exists(out):
    os.remove(out)
shutil.copyfile(src, out)

# relire toutes les entrées, remplacer le titre dans l'OPF, réécrire
with zipfile.ZipFile(out) as z:
    items = [(i, z.read(i.filename)) for i in z.infolist()]

with zipfile.ZipFile(out, "w") as z:
    for info, data in items:
        if info.filename.endswith(".opf"):
            txt = data.decode("utf-8")
            txt = re.sub(r"<dc:title>.*?</dc:title>", f"<dc:title>{new_title}</dc:title>", txt, flags=re.S)
            data = txt.encode("utf-8")
        z.writestr(info, data)

print(f"{out} — titre: {new_title}")
