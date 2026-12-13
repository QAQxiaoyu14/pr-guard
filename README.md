# YMTCProbe (M1) - passive NVMe observer for YMTC PC41Q (PCI 1E49:1081)

Read-only. Logs PCI config, PCIe link/ASPM/AER state and NVMe CAP/VS/CC/CSTS at attach, then samples
(1 Hz for ~2 min, then every 10 s) and logs only changes. Never writes to the device, never claims it.

A prebuilt .kext is NOT included: it cannot be linked correctly without Apple's ld64 (see chat). Build it on
GitHub's macOS runner instead (free, browser only, no Mac needed):

## Build with GitHub Actions (web UI only)
1. Create a GitHub account, then New repository (public = free Actions minutes).
2. "Add file" -> "Upload files": drag the files YMTCProbe.cpp, kmod_info.c, Info.plist, Makefile, README.md and the tools folder.
3. Hidden folders can get dropped on upload, so create the workflow by hand:
   "Add file" -> "Create new file", name it  .github/workflows/build.yml  and paste the contents of that file from this zip.
4. Open the Actions tab -> build-kext -> Run workflow (it also runs on every push).
5. When it finishes, open the run -> Artifacts -> download `YMTCProbe` (contains YMTCProbe.kext and build.log).
   If the run is red, download build.log (or copy the red lines) and send it back; the Makefile tries 5 link variants.
6. In the run log, `otool -hv` should show filetype KEXTBUNDLE. If it does not, do not install it.

## Install with OpenCore
- Copy YMTCProbe.kext to EFI/OC/Kexts/
- config.plist -> Kernel -> Add, one entry:
    BundlePath YMTCProbe.kext | ExecutablePath Contents/MacOS/YMTCProbe | PlistPath Contents/Info.plist
    Enabled true | MinKernel 24.0.0 | MaxKernel 25.99.99
- boot-args: add  msgbuf=1048576 ; keep -v keepsyms=1 debug=0x100
- If the machine stops booting after adding it, remove the Kernel->Add entry (edit config.plist from Windows via the EFI partition).

## Read the result (Recovery -> Utilities -> Terminal)
    dmesg | grep YMTCProbe
No YMTCProbe lines = not loaded or the PCI ID did not match (check Windows hardware IDs for VEN_1E49 DEV_1081).

## No-compile alternatives (tools/)
- tools/linux_dump.sh    run in an Ubuntu live USB: lspci -vvv, nvme id-ctrl/id-ns/show-regs/smart/error-log/features (HMB, APST).
- tools/recovery_dump.sh run in macOS Recovery Terminal after a bad boot: dmesg (Apple NVMe assert lines), ioreg PCI link properties,
                         diskutil, memory, loaded kexts. Write to a FAT32 partition to read it from Windows afterwards.

## How to read the probe output
- "config space reads 0xFFFF" or "MMIO ALL-ONES": device off the bus / link down -> power, ASPM, slot or drive; not an NVMe-protocol bug.
- CSTS CFS=1: controller fatal status (firmware crash). A host driver can only reset and retry.
- lnkSta gen/width below lnkCap: link trained down. lnkCtl aspmEnabled != 0: ASPM is on (try pci-aspm-default=0).
- aerUE/aerCE non-zero: PCIe errors on the link.
- CC EN=1 / RDY=1 before Apple's driver runs: controller left enabled with UEFI's queues; Apple's driver must reset it.
- Values that CHANGE while Apple's driver is attaching show what it does to the controller and when it dies.
