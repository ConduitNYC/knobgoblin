$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$docsDir = Join-Path $root 'docs'
New-Item -ItemType Directory -Force -Path $docsDir | Out-Null

Write-Host '1. Rebuilding KnobGoblin-Mobile.html...'
& powershell -ExecutionPolicy Bypass -File (Join-Path $root 'build-mobile.ps1')
if ($LASTEXITCODE -ne 0) { throw "build-mobile.ps1 failed ($LASTEXITCODE)" }

Write-Host '2. Generating crisp PNG icons (180, 192, 512) for iOS & iPadOS...'
Add-Type -AssemblyName System.Drawing

function New-KnobGoblinIcon([int]$size, [string]$outPath) {
  $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality

  $s = $size / 108.0

  # Brushed slate faceplate background (opaque so iOS doesn't add black edges)
  $bgBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.PointF(0, 0)),
    (New-Object System.Drawing.PointF(0, $size)),
    [System.Drawing.Color]::FromArgb(255, 34, 40, 52),
    [System.Drawing.Color]::FromArgb(255, 18, 21, 28)
  )
  $g.FillRectangle($bgBrush, 0, 0, $size, $size)
  $bgBrush.Dispose()

  # Subtle brushed-metal horizontal grain lines
  $grainPen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(14, 255, 255, 255), [float]([Math]::Max(1, $s * 0.6)))
  for ($y = 0; $y -lt $size; $y += [int][Math]::Max(2, [Math]::Round($s * 3))) {
    $g.DrawLine($grainPen, 0, $y, $size, $y)
  }
  $grainPen.Dispose()

  # Inner faceplate bevel frame
  $framePen = New-Object System.Drawing.Pen([System.Drawing.Color]::FromArgb(90, 255, 255, 255), [float]($s * 1.4))
  $g.DrawRectangle($framePen, [float](6 * $s), [float](6 * $s), [float](96 * $s), [float](96 * $s))
  $framePen.Dispose()

  # Outer knob shadow ring
  $ringBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 11, 13, 18))
  $g.FillEllipse($ringBrush, [float](24 * $s), [float](16 * $s), [float](60 * $s), [float](60 * $s))
  $ringBrush.Dispose()

  # Metallic knob skirt
  $knobBrush = New-Object System.Drawing.Drawing2D.LinearGradientBrush(
    (New-Object System.Drawing.PointF([float](28 * $s), [float](20 * $s))),
    (New-Object System.Drawing.PointF([float](80 * $s), [float](72 * $s))),
    [System.Drawing.Color]::FromArgb(255, 86, 95, 112),
    [System.Drawing.Color]::FromArgb(255, 34, 39, 48)
  )
  $g.FillEllipse($knobBrush, [float](28 * $s), [float](20 * $s), [float](52 * $s), [float](52 * $s))
  $knobBrush.Dispose()

  # Inner dark cap
  $capBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 26, 30, 38))
  $g.FillEllipse($capBrush, [float](35 * $s), [float](27 * $s), [float](38 * $s), [float](38 * $s))
  $capBrush.Dispose()

  # Glowing 808 orange indicator notch
  $notchBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(255, 255, 107, 43))
  $g.FillRectangle($notchBrush, [float](51.5 * $s), [float](23 * $s), [float](5 * $s), [float](19 * $s))
  $notchBrush.Dispose()

  # 4 classic TR-808 step LED bars along bottom
  $leds = @(
    @{ x = 18; c = [System.Drawing.Color]::FromArgb(255, 230, 57, 70) },
    @{ x = 37; c = [System.Drawing.Color]::FromArgb(255, 255, 107, 43) },
    @{ x = 56; c = [System.Drawing.Color]::FromArgb(255, 255, 183, 3) },
    @{ x = 75; c = [System.Drawing.Color]::FromArgb(255, 241, 250, 238) }
  )
  foreach ($led in $leds) {
    $b = New-Object System.Drawing.SolidBrush($led.c)
    $g.FillRectangle($b, [float]($led.x * $s), [float](84 * $s), [float](15 * $s), [float](9 * $s))
    $b.Dispose()
  }

  $g.Dispose()
  $bmp.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
}

New-KnobGoblinIcon 180 (Join-Path $docsDir 'apple-touch-icon.png')
New-KnobGoblinIcon 192 (Join-Path $docsDir 'icon-192.png')
New-KnobGoblinIcon 512 (Join-Path $docsDir 'icon-512.png')

Write-Host '3. Writing manifest.webmanifest, sw.js, and .nojekyll...'
$manifest = @'
{
  "name": "KnobGoblin 808 Synth",
  "short_name": "KnobGoblin",
  "description": "Playable Web Audio synth, 808 drum machine, 16-step sequencer, and live patch bay.",
  "start_url": "./",
  "scope": "./",
  "display": "standalone",
  "background_color": "#12151C",
  "theme_color": "#181D26",
  "orientation": "any",
  "icons": [
    {
      "src": "./icon-192.png",
      "sizes": "192x192",
      "type": "image/png",
      "purpose": "any maskable"
    },
    {
      "src": "./icon-512.png",
      "sizes": "512x512",
      "type": "image/png",
      "purpose": "any maskable"
    }
  ]
}
'@
[System.IO.File]::WriteAllText((Join-Path $docsDir 'manifest.webmanifest'), $manifest, (New-Object System.Text.UTF8Encoding($false)))

$sw = @'
const CACHE_NAME = 'knobgoblin-pwa-v040';
const ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './apple-touch-icon.png',
  './icon-192.png',
  './icon-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    caches.match(event.request).then((cached) => {
      const network = fetch(event.request)
        .then((res) => {
          if (res && res.status === 200 && res.type === 'basic') {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((c) => c.put(event.request, copy));
          }
          return res;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
'@
[System.IO.File]::WriteAllText((Join-Path $docsDir 'sw.js'), $sw, (New-Object System.Text.UTF8Encoding($false)))
[System.IO.File]::WriteAllText((Join-Path $docsDir '.nojekyll'), "", (New-Object System.Text.UTF8Encoding($false)))

Write-Host '4. Building docs/index.html with iOS/iPadOS PWA tags, safe-area CSS, and install helper...'
$mobileHtml = Get-Content (Join-Path $root 'KnobGoblin-Mobile.html') -Raw -Encoding UTF8

$iosHeadTags = @'
  <meta name="mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <meta name="apple-mobile-web-app-title" content="KnobGoblin" />
  <link rel="apple-touch-icon" sizes="180x180" href="./apple-touch-icon.png" />
  <link rel="icon" type="image/png" sizes="192x192" href="./icon-192.png" />
  <link rel="manifest" href="./manifest.webmanifest" />
  <meta name="theme-color" content="#181D26" />
  <title>KnobGoblin</title>
'@

$mobileHtml = $mobileHtml.Replace(
  "  <meta name=`"mobile-web-app-capable`" content=`"yes`" />`r`n  <meta name=`"theme-color`" content=`"#ff595e`" />`r`n  <title>KnobGoblin Mobile &amp; Tablet</title>",
  $iosHeadTags
).Replace(
  "  <meta name=`"mobile-web-app-capable`" content=`"yes`" />`n  <meta name=`"theme-color`" content=`"#ff595e`" />`n  <title>KnobGoblin Mobile &amp; Tablet</title>",
  $iosHeadTags
)

$iosCss = @'
/* iOS & iPadOS standalone PWA polish */
html, body {
  -webkit-touch-callout: none;
  -webkit-tap-highlight-color: transparent;
}
#app {
  padding-top: env(safe-area-inset-top, 0px);
  padding-left: env(safe-area-inset-left, 0px);
  padding-right: env(safe-area-inset-right, 0px);
}
.drum-pad, .step-btn, .kg-knob, .piano-key, .chord-pad, .jack-btn {
  -webkit-touch-callout: none;
  -webkit-user-select: none;
  user-select: none;
}
.ios-install-banner {
  display: flex; align-items: center; justify-content: space-between; gap: 10px;
  padding: 8px 12px; margin: 0 0 8px 0; border-radius: 10px;
  background: linear-gradient(90deg, #222938, #191e29);
  border: 1px solid rgba(255, 107, 43, 0.55); color: #f3f6fc; font-size: 12px;
}
.ios-install-banner strong { color: #ff8c42; }
.ios-install-close {
  background: transparent; border: 1px solid rgba(255,255,255,0.25); color: #f3f6fc;
  border-radius: 6px; padding: 3px 8px; font-weight: 700; cursor: pointer; flex-shrink: 0;
}
'@

$mobileHtml = $mobileHtml.Replace("  </style>", "`n$iosCss`n  </style>")

$iosScript = @'
  <script>
    (function () {
      if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
        window.addEventListener('load', function () {
          navigator.serviceWorker.register('./sw.js').catch(function () {});
        });
      }
      var ua = navigator.userAgent || '';
      var isIOS = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
      var isStandalone = !!window.navigator.standalone || window.matchMedia('(display-mode: standalone)').matches;
      if (isIOS && !isStandalone) {
        try {
          if (localStorage.getItem('kg_ios_banner_dismissed') === '1') return;
        } catch (_) {}
        window.addEventListener('DOMContentLoaded', function () {
          var app = document.getElementById('app');
          if (!app) return;
          var bar = document.createElement('div');
          bar.className = 'ios-install-banner';
          bar.innerHTML = '<span>📱 <strong>Install as App:</strong> Tap Safari <strong>Share</strong> → <strong>Add to Home Screen</strong> (flip iPhone Ring/Silent switch on for sound).</span>';
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'ios-install-close';
          btn.textContent = '✕';
          btn.setAttribute('aria-label', 'Dismiss install tip');
          btn.addEventListener('click', function () {
            bar.remove();
            try { localStorage.setItem('kg_ios_banner_dismissed', '1'); } catch (_) {}
          });
          bar.appendChild(btn);
          app.insertBefore(bar, app.firstChild);
        });
      }
    })();
  </script>
</body>
'@

$mobileHtml = $mobileHtml.Replace("</body>", $iosScript)
[System.IO.File]::WriteAllText((Join-Path $docsDir 'index.html'), $mobileHtml, (New-Object System.Text.UTF8Encoding($false)))

Write-Host "Built iOS/iPadOS PWA in $docsDir"
Get-ChildItem $docsDir | Select-Object Name, Length | Format-Table -AutoSize
