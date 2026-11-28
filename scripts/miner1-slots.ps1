# Slot-level truth for the "7 of 8 slots powered" question.
# SMBIOS slot table + every PCIe root port on the chipset + which buses actually carry a device.
$ErrorActionPreference = 'Continue'

'== clock'
'now {0}  tz {1}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), (Get-TimeZone).Id

'== SMBIOS slot table (Win32_SystemSlot)'
$slots = @(Get-CimInstance Win32_SystemSlot -ErrorAction SilentlyContinue)
foreach ($s in $slots) {
  '{0,-8} usage={1} status={2,-10} type={3} bus={4} dev={5} fn={6}' -f `
    $s.SlotDesignation, $s.CurrentUsage, $s.Status, $s.SlotType, $s.BusNumber, $s.DeviceNumber, $s.SegmentGroupNumber
}
'slots declared: {0}  in use (usage=4): {1}  available (usage=3): {2}' -f `
  $slots.Count, @($slots | Where-Object CurrentUsage -eq 4).Count, @($slots | Where-Object CurrentUsage -eq 3).Count

''
'== PCIe root ports / bridges present on the bus'
$ports = @(Get-PnpDevice -PresentOnly -Class System -ErrorAction SilentlyContinue | Where-Object { $_.FriendlyName -match 'PCI Express Root Port|PCI-to-PCI|PCI Express Root Complex' })
foreach ($p in $ports) {
  $bus = (Get-PnpDeviceProperty -InstanceId $p.InstanceId -KeyName 'DEVPKEY_Device_BusNumber' -ErrorAction SilentlyContinue).Data
  $loc = (Get-PnpDeviceProperty -InstanceId $p.InstanceId -KeyName 'DEVPKEY_Device_LocationInfo' -ErrorAction SilentlyContinue).Data
  '{0,-34} status={1,-8} bus={2,-4} loc={3}' -f $p.FriendlyName, $p.Status, $bus, $loc
}
'root ports / bridges found: {0}' -f $ports.Count

''
'== every PCI device with its bus number (what is where)'
Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.InstanceId -like 'PCI\VEN_*' } | ForEach-Object {
  $bus = (Get-PnpDeviceProperty -InstanceId $_.InstanceId -KeyName 'DEVPKEY_Device_BusNumber' -ErrorAction SilentlyContinue).Data
  [pscustomobject]@{ bus = [int]$bus; cls = [string]$_.Class; status = [string]$_.Status; name = $_.FriendlyName; id = ($_.InstanceId -replace '^PCI\\','') }
} | Sort-Object bus | ForEach-Object { '{0,4}  {1,-12} {2,-8} {3}' -f $_.bus, $_.cls, $_.status, $_.name }

''
'== distinct PCI buses carrying at least one device'
$buses = Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.InstanceId -like 'PCI\VEN_*' } | ForEach-Object {
  (Get-PnpDeviceProperty -InstanceId $_.InstanceId -KeyName 'DEVPKEY_Device_BusNumber' -ErrorAction SilentlyContinue).Data
} | Where-Object { $_ -ne $null } | Sort-Object -Unique
'populated buses: {0}' -f ($buses -join ', ')

''
'== nvidia-smi inventory'
& 'C:\Windows\System32\nvidia-smi.exe' --query-gpu=index,name,pci.bus_id,memory.total,driver_version --format=csv 2>&1
''
'== wmic-free PCI device count by class'
Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Group-Object Class | Sort-Object Count -Descending | Select-Object -First 10 | ForEach-Object { '  {0,-16} {1}' -f $_.Name, $_.Count }
