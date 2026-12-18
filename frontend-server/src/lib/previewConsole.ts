/**
 * Instrumentação do preview para capturar console/erros desde o início.
 * O HTML é carregado em iframe via srcdoc (mesma origem), então o script roda
 * antes do conteúdo do projeto e envia os registros por postMessage.
 */

export const PREVIEW_CONSOLE_MARKER = '__calmonConsole';

const INSTRUMENTATION = `
(function () {
  var marker = '${PREVIEW_CONSOLE_MARKER}';
  var send = function (level, args) {
    try {
      var text = Array.prototype.map.call(args, function (value) {
        try { return typeof value === 'string' ? value : JSON.stringify(value); }
        catch (error) { return String(value); }
      }).join(' ');
      parent.postMessage({ [marker]: true, level: level, text: text }, '*');
    } catch (error) {}
  };
  ['log', 'info', 'warn', 'error'].forEach(function (level) {
    var original = console[level];
    console[level] = function () {
      send(level, arguments);
      if (original) original.apply(console, arguments);
    };
  });
  window.addEventListener('error', function (event) {
    send('error', [event.message + ' @ ' + (event.filename || 'preview') + ':' + (event.lineno || 0)]);
  });
  window.addEventListener('unhandledrejection', function (event) {
    send('error', ['Promessa rejeitada: ' + String(event.reason)]);
  });
  if (window.fetch) {
    var originalFetch = window.fetch;
    window.fetch = function () {
      var input = arguments[0];
      var target = typeof input === 'string' ? input : (input && input.url) || '';
      return originalFetch.apply(this, arguments).then(
        function (response) {
          if (!response.ok) send('warn', ['fetch ' + response.status + ' ' + target]);
          return response;
        },
        function (error) {
          send('error', ['fetch falhou: ' + target + ' · ' + String(error)]);
          throw error;
        }
      );
    };
  }
  if (window.XMLHttpRequest) {
    var originalOpen = XMLHttpRequest.prototype.open;
    var originalSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__calmonUrl = String(url || '');
      return originalOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function () {
      var xhr = this;
      xhr.addEventListener('error', function () {
        send('error', ['XHR falhou: ' + (xhr.__calmonUrl || '')]);
      });
      xhr.addEventListener('load', function () {
        if (xhr.status >= 400) send('warn', ['XHR ' + xhr.status + ' ' + (xhr.__calmonUrl || '')]);
      });
      return originalSend.apply(this, arguments);
    };
  }
})();
`;

/** Injeta <base> (para URLs relativas) e o capturador de console no HTML. */
export function instrumentPreviewHtml(source: string, absoluteUrl: string): string {
  const base = `<base href="${absoluteUrl}">`;
  const withBase = source.includes('<head>')
    ? source.replace('<head>', `<head>${base}`)
    : base + source;
  const script = `<script>${INSTRUMENTATION}</script>`;
  return withBase.includes('</head>')
    ? withBase.replace('</head>', `${script}</head>`)
    : script + withBase;
}
