#!/bin/bash
# Run in an Ubuntu live USB (as root):   sudo bash linux_dump.sh
# Collects everything YMTCProbe would show statically, plus the NVMe identify data. No macOS, no kext.
OUT=${1:-ymtc_linux_dump.txt}
exec > >(tee "$OUT") 2>&1
echo "== $(date)"; uname -a
apt-get install -y nvme-cli pciutils >/dev/null 2>&1 || echo "(could not apt install nvme-cli/pciutils; need network)"
BDF=$(lspci -D -nn | grep -i "1e49:1081" | awk '{print $1}' | head -1)
echo "== NVMe PCI address: ${BDF:-NOT FOUND}"
if [ -z "$BDF" ]; then lspci -nn | grep -i -E "non-volatile|nvme"; exit 1; fi
echo "== lspci -vvv (link status, ASPM, AER, MSI-X, L1 substates)"; lspci -vvv -s "$BDF"
DEV=$(ls /dev/nvme?n1 2>/dev/null | head -1); CTL=${DEV%n1}
echo "== nvme list"; nvme list
echo "== id-ctrl -H   (look at: hmpre / hmmin = HMB, apsta, npss, mdts, oncs, sqes/cqes)"; nvme id-ctrl "$CTL" -H
echo "== id-ns -H     (LBA formats)"; nvme id-ns "$DEV" -H
echo "== show-regs -H (CAP / VS / CC / CSTS as Linux sees them)"; nvme show-regs "$CTL" -H
echo "== smart-log";  nvme smart-log "$CTL"
echo "== error-log";  nvme error-log "$CTL"
for f in 0x01 0x02 0x07 0x0b 0x0c 0x0d; do echo "== get-feature $f (0x02 power mgmt, 0x07 queues, 0x0c APST, 0x0d HMB)"; nvme get-feature "$CTL" -f $f -H 2>&1; done
echo "== kernel log"; dmesg | grep -i -E "nvme|pcie|aer"
echo "== Linux quirk table hits for vendor 1e49 (needs kernel source, skip if absent)"
