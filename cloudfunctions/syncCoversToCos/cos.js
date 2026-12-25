const crypto = require('crypto');

function cosEncodePath(key) {
  return '/' + key.split('/').map(encodeURIComponent).join('/');
}

function hmacSha1(key, msg) {
  return crypto.createHmac('sha1', key).update(msg).digest('hex');
}

function sha1(msg) {
  return crypto.createHash('sha1').update(msg).digest('hex');
}

function signCosRequest({ method, pathname, host, secretId, secretKey, nowSec = Math.floor(Date.now() / 1000) }) {
  const keyTime = `${nowSec - 60};${nowSec + 600}`;
  const signKey = hmacSha1(secretKey, keyTime);
  const httpString = `${method.toLowerCase()}\n${pathname}\n\nhost=${encodeURIComponent(host.toLowerCase())}\n`;
  const stringToSign = `sha1\n${keyTime}\n${sha1(httpString)}\n`;
  const signature = hmacSha1(signKey, stringToSign);
  return [
    'q-sign-algorithm=sha1',
    `q-ak=${secretId}`,
    `q-sign-time=${keyTime}`,
    `q-key-time=${keyTime}`,
    'q-header-list=host',
    'q-url-param-list=',
    `q-signature=${signature}`,
  ].join('&');
}

// COS signs the raw UTF-8 key. Percent encoding belongs only on the HTTP request.
function putRequest({ key, host, secretId, secretKey, nowSec }) {
  return {
    path: cosEncodePath(key),
    headers: {
      Host: host,
      Authorization: signCosRequest({ method: 'PUT', pathname: '/' + key, host, secretId, secretKey, nowSec }),
      'x-cos-forbid-overwrite': 'true',
    },
  };
}

module.exports = { cosEncodePath, signCosRequest, putRequest };
