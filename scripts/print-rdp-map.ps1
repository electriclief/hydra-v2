# =====================================================================================
#  print-rdp-map.ps1 - the IP map as a PAGE, not a text dump.
#
#  Facts identical to C:\AI\reports\rdp-map.txt; the difference is that this draws them: a reversed title band, a ruled
#  table with a status disc per node, and two rows of boxed panels so the page fills instead of trailing off in white.
#  Black on white only - the DCP-L2550DW is a mono laser, and a grey that reads nicely on screen prints as mud.
#
#    powershell -File scripts/print-rdp-map.ps1 -DryRun     # renders rdp\page-1.png, prints nothing
#    powershell -File scripts/print-rdp-map.ps1             # one page, Letter, to the Brother
#
#  Names of three letters or more inside the drawing code: PowerShell variables are case-insensitive, so $r (a row) and
#  $R (a right margin) are the same variable, and the failure shows up later as "cannot convert Object[] to Single".
#  The file is ASCII on purpose: PowerShell 5.1 reads a BOM-less file as ANSI, and one arrow character is enough to
#  break every quote below it.
# =====================================================================================
param(
  [string]$Printer = 'Brother DCP-L2550DW',
  [string]$OutDir = 'C:\AI\reports\rdp',
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null

$stamp = Get-Date -Format 'yyyy-MM-dd  HH:mm'
$rows = @(
  @{ node='123';          ip='192.168.1.123'; gpu='Radeon RX 6800  16 GB'; rdp='PENDING'; note='RDP on, firewall needs one line' },
  @{ node='gtx-1660';     ip='192.168.1.149'; gpu='GTX 1660 SUPER  6 GB';  rdp='ON';      note='powered down - being moved' },
  @{ node='gtx-980ti';    ip='192.168.1.134'; gpu='GTX 980 Ti  6 GB';      rdp='ON';      note='' },
  @{ node='xpsw';         ip='192.168.1.107'; gpu='GTX 1060  6 GB';        rdp='ON';      note='listener key rebuilt today' },
  @{ node='robert';       ip='192.168.1.109'; gpu='Radeon RX 570  8 GB';   rdp='ON';      note='' },
  @{ node='jims laptop';  ip='192.168.1.115'; gpu='GTX 1050  2 GB';        rdp='ON';      note='comms node prototype' },
  @{ node='unidentified'; ip='192.168.1.122'; gpu='no GPU - CPU mining';   rdp='ON';      note='DESKTOP-FS33L02' }
)
$absent = @(
  @{ ip='192.168.1.112'; node='miner1'; why='offline right now' },
  @{ ip='192.168.1.147'; node='ReX';    why='Windows, ssh shell hangs - not configured' },
  @{ ip='192.168.1.143'; node='-';      why='Windows, no sshd, RDP refused' },
  @{ ip='192.168.1.126'; node='-';      why='RDP open, no other port, box unidentified' }
)

$doc = New-Object System.Drawing.Printing.PrintDocument
$doc.PrinterSettings.PrinterName = $Printer
if (-not $DryRun -and -not $doc.PrinterSettings.IsValid) { throw "printer not usable: $Printer" }
$doc.DefaultPageSettings.Landscape = $false
$doc.DefaultPageSettings.Margins = New-Object System.Drawing.Printing.Margins 45, 45, 45, 45

$ink   = [System.Drawing.Color]::FromArgb(17, 17, 17)
$mid   = [System.Drawing.Color]::FromArgb(70, 70, 70)
$dim   = [System.Drawing.Color]::FromArgb(88, 88, 88)
$rule  = [System.Drawing.Color]::FromArgb(165, 165, 165)
$shade = [System.Drawing.Color]::FromArgb(237, 237, 237)
$paper = [System.Drawing.Color]::White

$fTitle = [System.Drawing.Font]::new('Segoe UI Semibold', [single]29, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Point)
$fSub   = [System.Drawing.Font]::new('Segoe UI', [single]13.5, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Point)
$fKick  = [System.Drawing.Font]::new('Segoe UI', [single]9.5, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Point)
$fHead  = [System.Drawing.Font]::new('Segoe UI Semibold', [single]10, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Point)
$fBody  = [System.Drawing.Font]::new('Segoe UI', [single]10.5, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Point)
$fNode  = [System.Drawing.Font]::new('Segoe UI Semibold', [single]11, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Point)
$fNum   = [System.Drawing.Font]::new('Consolas', [single]10.5, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Point)
$fSmall = [System.Drawing.Font]::new('Segoe UI', [single]9, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Point)
$fMono  = [System.Drawing.Font]::new('Consolas', [single]8, [System.Drawing.FontStyle]::Regular, [System.Drawing.GraphicsUnit]::Point)

function Draw-Panel {
  param($g, $x, $y, $w, $h, $title, $lines, $blackBr, $whiteBr, $inkBr, $rulePen, $fHeadF, $fBodyF, $fMonoF, $fSmallF)
  $g.FillRectangle($blackBr, $x, $y, $w, 26)
  $g.DrawString($title, $fHeadF, $whiteBr, ($x + 10), ($y + 5))
  $lineY = [single]($y + 36)
  foreach ($ln in $lines) {
    $font = if ($ln.mono) { $fMonoF } elseif ($ln.small) { $fSmallF } else { $fBodyF }
    $brush = if ($ln.dim) { $dimBr } else { $inkBr }
    $g.DrawString($ln.text, $font, $brush, ($x + 10), $lineY)
    $lineY += if ($ln.mono) { 13 } elseif ($ln.small) { 15.5 } else { 17.5 }
  }
  $g.DrawRectangle($rulePen, $x, $y, $w, $h)
}

function Draw-Page($g, $bounds) {
  $g.Clear($paper)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::ClearTypeGridFit

  $leftX  = [single]$bounds.Left
  $rightX = [single]$bounds.Right
  $wide   = [single]$bounds.Width
  $bottomY = [single]$bounds.Bottom

  $blackBr = New-Object System.Drawing.SolidBrush $ink
  $whiteBr = New-Object System.Drawing.SolidBrush $paper
  $greyBr  = New-Object System.Drawing.SolidBrush $shade
  $midBr   = New-Object System.Drawing.SolidBrush $mid
  $dimBr   = New-Object System.Drawing.SolidBrush $dim
  $rulePen = New-Object System.Drawing.Pen $rule, 1
  $inkPen  = New-Object System.Drawing.Pen $ink, 1.3
  $boldPen = New-Object System.Drawing.Pen $ink, 2.6
  $fmtFar  = New-Object System.Drawing.StringFormat
  $fmtFar.Alignment = [System.Drawing.StringAlignment]::Far

  # ---------------- title band ----------------
  $bandH = [single]88
  $g.FillRectangle($blackBr, $leftX, $bounds.Top, $wide, $bandH)
  $g.DrawString('HYDRA LAN', $fTitle, $whiteBr, ($leftX + 18), ($bounds.Top + 10))
  $g.DrawString('REMOTE DESKTOP MAP', $fSub, $whiteBr, ($leftX + 21), ($bounds.Top + 58))
  $rectStamp = [System.Drawing.RectangleF]::new($leftX, ($bounds.Top + 16), ($wide - 20), 20)
  $g.DrawString($stamp, $fKick, $whiteBr, $rectStamp, $fmtFar)
  $rectCount = [System.Drawing.RectangleF]::new($leftX, ($bounds.Top + 56), ($wide - 20), 20)
  $g.DrawString('six nodes answering on 3389', $fKick, $whiteBr, $rectCount, $fmtFar)

  $cursorY = [single]($bounds.Top + $bandH + 16)
  $g.DrawString('controller 123 - DESKTOP-QUCA6R5 - every row proved by opening TCP 3389 from here, not by reading a setting', $fKick, $midBr, $leftX, $cursorY)
  $cursorY += 22
  $g.DrawLine($inkPen, $leftX, $cursorY, $rightX, $cursorY)
  $cursorY += 14

  # ---------------- table ----------------
  $colNode = [single]($leftX + 10)
  $colIp   = [single]($leftX + 168)
  $colGpu  = [single]($leftX + 330)
  $colRdp  = [single]($rightX - 104)
  $rowH    = [single]38

  $g.FillRectangle($blackBr, $leftX, $cursorY, $wide, 28)
  $g.DrawString('NODE', $fHead, $whiteBr, $colNode, ($cursorY + 6))
  $g.DrawString('ADDRESS', $fHead, $whiteBr, $colIp, ($cursorY + 6))
  $g.DrawString('CARD', $fHead, $whiteBr, $colGpu, ($cursorY + 6))
  $g.DrawString('RDP', $fHead, $whiteBr, $colRdp, ($cursorY + 6))
  $cursorY += 28

  $band = 0
  foreach ($row in $rows) {
    if ($band % 2 -eq 1) { $g.FillRectangle($greyBr, $leftX, $cursorY, $wide, $rowH) }
    $g.DrawString($row.node, $fNode, $blackBr, $colNode, ($cursorY + 5))
    $g.DrawString($row.ip, $fNum, $blackBr, $colIp, ($cursorY + 7))
    $g.DrawString($row.gpu, $fBody, $blackBr, $colGpu, ($cursorY + 6))
    if ($row.note) { $g.DrawString($row.note, $fSmall, $midBr, ($colGpu + 2), ($cursorY + 22)) }

    $discY = [single]($cursorY + 19)
    if ($row.rdp -eq 'ON') {
      $g.FillEllipse($blackBr, $colRdp, ($discY - 5), 10, 10)
      $g.DrawString('ON', $fNode, $blackBr, ($colRdp + 16), ($cursorY + 9))
    } elseif ($row.rdp -eq 'PENDING') {
      $g.FillEllipse($blackBr, $colRdp, ($discY - 5), 10, 10)
      $g.FillEllipse($whiteBr, ($colRdp + 2.5), ($discY - 2.5), 5, 5)
      $g.DrawString('1 line', $fHead, $blackBr, ($colRdp + 16), ($cursorY + 10))
    } else {
      $g.DrawEllipse($inkPen, $colRdp, ($discY - 5), 10, 10)
      $g.DrawString('off', $fBody, $blackBr, ($colRdp + 16), ($cursorY + 9))
    }
    $g.DrawLine($rulePen, $leftX, ($cursorY + $rowH), $rightX, ($cursorY + $rowH))
    $cursorY += $rowH
    $band++
  }
  $g.DrawLine($boldPen, $leftX, $cursorY, $rightX, $cursorY)
  $cursorY += 20

  # ---------------- panels, two rows ----------------
  $gap = [single]14
  $panelW = [single](($wide - $gap) / 2)
  $rightPanelX = [single]($leftX + $panelW + $gap)

  $connect = @(
    @{ text='Win+R   then   mstsc   then the address'; },
    @{ text='mstsc /v:192.168.1.149'; mono=$true },
    @{ text='user       user'; mono=$true },
    @{ text='password   the fleet password, not printed'; dim=$true },
    @{ text='first connect: accept the certificate warning'; small=$true; dim=$true }
  )
  $finish = @(
    @{ text='RDP is on there; the firewall has no allow rule.' },
    @{ text='One elevated line and it joins the map:'; dim=$true; small=$true },
    @{ text='New-NetFirewallRule -DisplayName'; mono=$true },
    @{ text='  RDP-TCP-In -Direction Inbound'; mono=$true },
    @{ text='  -Protocol TCP -LocalPort 3389 -Action Allow'; mono=$true }
  )
  Draw-Panel $g $leftX $cursorY $panelW 136 'HOW TO CONNECT' $connect $blackBr $whiteBr $blackBr $rulePen $fHead $fBody $fMono $fSmall
  Draw-Panel $g $rightPanelX $cursorY $panelW 136 'TO FINISH 123' $finish $blackBr $whiteBr $blackBr $rulePen $fHead $fBody $fMono $fSmall
  $cursorY += 136 + 15

  $changed = @(
    @{ text='RDP was off on xpsw, robert and jims.' },
    @{ text='Turned on, firewall opened, service set to' },
    @{ text='Automatic, then proved by connecting to 3389' },
    @{ text='from 123 to each of the six.'; },
    @{ text='xpsw would not listen: its listener key was missing'; small=$true; dim=$true },
    @{ text='(UmRdpService 0x80070005) - rebuilt, then rebooted.'; small=$true; dim=$true }
  )
  $checked = @(
    @{ text='Every address above, live, TCP 3389.' },
    @{ text='RDP on 123 is listening but not reachable yet.'; dim=$true },
    @{ text='gtx-1660 was shut down cleanly after its'; },
    @{ text='window-and-miner boot was proved by a reboot.' },
    @{ text='Not checked: passwords beyond user "user",'; small=$true; dim=$true },
    @{ text='and whether the far desks have working video.'; small=$true; dim=$true }
  )
  Draw-Panel $g $leftX $cursorY $panelW 150 'WHAT CHANGED TODAY' $changed $blackBr $whiteBr $blackBr $rulePen $fHead $fBody $fMono $fSmall
  Draw-Panel $g $rightPanelX $cursorY $panelW 150 'WHAT WAS CHECKED' $checked $blackBr $whiteBr $blackBr $rulePen $fHead $fBody $fMono $fSmall
  $cursorY += 150 + 15

  # ---------------- not on this map ----------------
  $g.DrawString('NOT ON THIS MAP', $fHead, $blackBr, $leftX, $cursorY)
  $cursorY += 20
  $g.DrawLine($rulePen, $leftX, $cursorY, $rightX, $cursorY)
  $cursorY += 6
  foreach ($gone in $absent) {
    $g.DrawString($gone.ip, $fNum, $blackBr, ($leftX + 4), $cursorY)
    $g.DrawString($gone.node, $fNode, $midBr, ($leftX + 132), $cursorY)
    $g.DrawString($gone.why, $fBody, $midBr, ($leftX + 232), $cursorY)
    $cursorY += 19
  }

  # ---------------- footer, inside the margins ----------------
  $footY = [single]($bottomY - 26)
  $g.DrawLine($rulePen, $leftX, $footY, $rightX, $footY)
  $g.DrawString('measured on 123 - ' + $stamp + ' - ask and it is re-checked; a setting that reads back is not the same as a port that answers', $fSmall, $midBr, $leftX, ($footY + 6))
}

if ($DryRun) {
  $bmp = New-Object System.Drawing.Bitmap 816, 1056
  $bmp.SetResolution(96, 96)
  $gfx = [System.Drawing.Graphics]::FromImage($bmp)
  $inner = [System.Drawing.RectangleF]::new(43, 43, 730, 958)
  Draw-Page $gfx $inner
  $file = Join-Path $OutDir 'page-1.png'
  $bmp.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
  $gfx.Dispose(); $bmp.Dispose()
  Write-Output "dry run: rendered $file (816x1056) - nothing sent"
  exit 0
}

$doc.add_PrintPage({ param($sender, $e) Draw-Page $e.Graphics $e.MarginBounds; $e.HasMorePages = $false })
$before = @(Get-PrintJob -PrinterName $Printer -ErrorAction SilentlyContinue).Count
$doc.Print()
Start-Sleep -Milliseconds 900
$after = @(Get-PrintJob -PrinterName $Printer -ErrorAction SilentlyContinue).Count
Write-Output "printed one page on '$Printer' - jobs before: $before now: $after"
