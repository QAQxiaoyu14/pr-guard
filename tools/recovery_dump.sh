#!/bin/bash
# Run in the macOS Recovery Terminal, ideally right after a bad boot (disk missing / stuck loading volumes).
#   bash /Volumes/<where this file is>/recovery_dump.sh /Volumes/LOG      (or leave the argument off -> /private/tmp)
# No kext needed. Output is one text file you can read in Windows afterwards if you wrote it to a FAT32 partition.
DIR=${1:-/private/tmp}
OUT="$DIR/ymtc_recovery_$(date +%H%M%S).txt"
{
echo "== date / uname / version"; date; uname -a; sw_vers 2>&1
echo "== boot-args"; sysctl kern.bootargs 2>&1
echo "== dmesg: nvme / assert / pci / apfs / timeouts / YMTCProbe (last 300 matches)"
dmesg | grep -i -E "nvme|assert|pcie|ioPCI|apfs|timeout|abort|YMTCProbe" | tail -300
echo "== ioreg: PCI devices with link/identity properties"
ioreg -c IOPCIDevice -l -w0 | grep -E "\+-o|IOPCIExpressLink|IOPCIExpressCapabilities|\"vendor-id\"|\"device-id\"|\"IOName\""
echo "== ioreg: anything NVMe"; ioreg -l -w0 | grep -i nvme | head -100
echo "== diskutil list (can be slow)"; diskutil list 2>&1
echo "== mount / df"; mount; df -h
echo "== memory"; sysctl hw.memsize kern.memorystatus_level vm.page_free_count 2>&1
echo "== loaded kexts (nvme / pci / ymtc)"
(kextstat 2>/dev/null || kmutil showloaded 2>/dev/null) | grep -i -E "nvme|pci|ymtc"
echo "== top"; top -l 1 -n 5 2>&1 | head -15
echo "== tail of install.log"; tail -n 80 /var/log/install.log 2>&1
} > "$OUT" 2>&1
echo "wrote $OUT"
