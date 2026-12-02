"""Build the self-contained, offline HTML from the repository sources."""
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parent
ENTRY = ROOT / "plot profile小工具.html"
OUTPUT = ROOT / "分享版" / ENTRY.name


def build():
    html = ENTRY.read_text(encoding="utf-8")

    def inline_styles(match):
        css = (ROOT / match.group(1)).read_text(encoding="utf-8").rstrip()
        if re.search(r"</style\b", css, re.IGNORECASE):
            raise ValueError("An inline stylesheet contains a closing style tag")
        return "  <style>\n" + css + "\n  </style>"

    html = re.sub(r'  <link rel="stylesheet" href="(assets/[^"]+)">', inline_styles, html)

    scripts = []

    def collect_script(match):
        path = match.group(1)
        code = (ROOT / path).read_text(encoding="utf-8")
        code = re.sub(r"^\s*//# sourceMappingURL=.*$", "", code, flags=re.MULTILINE).strip()
        if re.search(r"</script\b|<!--", code, re.IGNORECASE):
            raise ValueError(f"Source is unsafe to inline directly: {path}")
        scripts.append("<script>\n" + code + "\n</script>")
        return ""

    html = re.sub(r'  <script defer src="(assets/[^"]+)"></script>\n', collect_script, html)
    if not scripts or html.count("</body>") != 1:
        raise ValueError("The HTML entry did not contain the expected inlining points")
    project = (ROOT / "LICENSE").read_text(encoding="utf-8").strip()
    third_party = (ROOT / "THIRD_PARTY_NOTICES.txt").read_text(encoding="utf-8").strip()
    text = ("Project license\n\n" + project + "\n\nBundled dependency notices\n\n" + third_party).replace("-->", "-- >")
    footer = "<!-- " + text + "\n-->\n" + "\n".join(scripts) + "\n"
    OUTPUT.parent.mkdir(exist_ok=True)
    OUTPUT.write_text(html.replace("</body>", footer + "</body>", 1), encoding="utf-8", newline="\n")
    print(OUTPUT)


if __name__ == "__main__":
    build()
