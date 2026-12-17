"""How the image viewer (Orthanc's Stone viewer) looks to Scancare (client, 17 Dec 2026): the ruler and other marks were
a thin dull green that could hardly be seen, and the buttons and words were small.

The viewer is a program we pass through, not one we build, so its page gets a small addition on the way (routers/pacs.py
viewer_proxy): larger buttons and words, and marks drawn bright yellow, thicker, with larger figures. The marks are
drawn by its WebGL shaders; the two that draw lines and letters are widened as the browser loads them. If a new version
of the viewer words them differently nothing is changed and the viewer works as it came. The images are not touched.
"""
from __future__ import annotations

import json

MARKS, CHOSEN = [255, 224, 0], [255, 255, 130]   # bright yellow; the figures, and the mark under the mouse, lighter
LINE, LETTERS = 2.4, 0.9                         # lines 2.4 times as thick, letters 90% larger

_ADD = """
<style id="roy-viewer-look">
  .wvButton--underline, .fa.wvButton--underline { font-size: 1.85rem !important; width: 4.3rem !important; opacity: 1 !important; color: #fff !important; }
  .wvButton--underline.active { background: #1d4ed8 !important; border-color: #ffe000 !important; border-radius: 4px; }
  .wvButton--underline:hover { background: rgba(255,255,255,.16) !important; border-radius: 4px; }
  .wv-overlay-topleft, .wv-overlay-topright, .wv-overlay-bottomright, .wv-overlay-bottomleft { font-size: 1.15em !important; font-weight: 600; color: #fff !important; text-shadow: 0 0 3px #000, 0 0 3px #000; }
  .wvInputInstanceNumber { font-size: 1em !important; }
  .tooltip-inner { font-size: 1.3rem !important; }
</style>
<script>
(function () {
  var LINE = %s, LETTERS = %s;
  [window.WebGLRenderingContext, window.WebGL2RenderingContext].forEach(function (GL) {
    if (!GL) return;
    var source = GL.prototype.shaderSource, attach = GL.prototype.attachShader, link = GL.prototype.linkProgram;
    GL.prototype.shaderSource = function (shader, text) {
      try {
        if (text.indexOf('a_miter_direction * u_thickness') >= 0) {
          text = text.replace('a_miter_direction * u_thickness', 'a_miter_direction * u_thickness * ' + LINE.toFixed(2));
        } else if (text.indexOf('gl_Position = u_matrix * a_position;') >= 0 && text.indexOf('a_texcoord') >= 0) {
          text = text.replace('void main()', 'uniform float roy_bigger;\\nvoid main()')
                     .replace('u_matrix * a_position;', 'u_matrix * vec4(a_position.xy * (1.0 + roy_bigger), a_position.zw);');
        }
        shader.royLetters = text.indexOf('vec4(u_color * v.w, v.w)') >= 0;
        if (shader.royLetters) text = text.replace('vec4(u_color * v.w, v.w)', 'vec4(u_color * min(1.0, v.w * 1.6), min(1.0, v.w * 1.6))');
      } catch (e) { /* as it came */ }
      return source.call(this, shader, text);
    };
    GL.prototype.attachShader = function (program, shader) {
      if (shader && shader.royLetters) program.royLetters = true;
      return attach.call(this, program, shader);
    };
    GL.prototype.linkProgram = function (program) {
      link.call(this, program);
      if (!program.royLetters) return;
      var at = this.getUniformLocation(program, 'roy_bigger');
      if (!at) return;
      var before = this.getParameter(this.CURRENT_PROGRAM);
      this.useProgram(program);
      this.uniform1f(at, LETTERS);
      this.useProgram(before);
    };
  });
})();
</script>
""" % (LINE, LETTERS)


def page(body: bytes) -> bytes:
    """The viewer's page with the addition at the end of its head."""
    return body.replace(b"</head>", _ADD.encode() + b"</head>", 1)


def settings(body: bytes) -> bytes:
    """The viewer's configuration with our colours for the marks."""
    try:
        cfg = json.loads(body)
        cfg["StoneWebViewer"].update(AnnotationsColor=MARKS, HighlightedAnnotationsColor=CHOSEN)
        return json.dumps(cfg).encode()
    except Exception:
        return body


DRESSED = {"stone-webviewer/index.html": (page, "text/html; charset=utf-8"),
           "stone-webviewer/configuration.json": (settings, "application/json")}
