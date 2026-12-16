+++
title = "폐쇄망 Rocky Linux 물리 서버 RAID 1 전환, ReaR OS 백업 및 콘솔 복구 트러블슈팅"
date = 2026-12-16
description = "온프레미스 폐쇄망 물리 서버 환경에서 storcli64·ilorest를 활용한 RAID 0→1 온라인 전환과 ReaR·tar 기반 OS 백업, 그리고 부팅 장애 시 콘솔 복구 절차를 정리한다."
draft = false

[taxonomies]
categories = ["Infrastructure"]
tags = ["Linux", "RAID", "ReaR", "storcli64", "Troubleshooting"]
authors = ["cocoparoma"]

[extra]
toc = true
+++

## 배경 및 문제 상황

온프레미스 폐쇄망 환경에서 Rocky Linux 9 기반 물리 서버를 운영하다 보면, 초기 구축 단계에서 단일 디스크(RAID 0)로 구성되어 있던 볼륨을 가용성 확보를 위해 **RAID 1(미러링)로 전환**해야 하는 상황이 발생한다.

디스크 구성을 변경하는 작업은 사소한 실수나 예상치 못한 하드웨어·부트로더 불일치만으로도 OS 부팅 불능으로 이어질 수 있다. 특히 외부 인터넷이 차단된 폐쇄망 환경에서는 패키지 설치나 즉각적인 검색이 불가능하기 때문에, 아래 세 가지를 하나의 흐름으로 묶어 철저히 준비해야 한다.

1. **사전 OS 백업 확보**: ReaR(Relax-and-Recover) 기반 백업 및 패키지 의존성 제약 시 `tar` 대안 수립
2. **스토리지·부트 컨트롤러 검증 및 RAID 전환**: `storcli64` 온라인 마이그레이션과 `ilorest`를 통한 전용 부트 컨트롤러 상태 확인
3. **최악의 상황을 대비한 물리 콘솔 복구 시나리오**: Emergency 셸 또는 Rescue 환경에서의 `chroot` 복원

> [!NOTE]
> 본 글은 실제 온프레미스 엔터프라이즈 서버(Rocky Linux 9.x, x86 물리 서버) 작업 경험을 바탕으로 작성했으며, 모든 호스트명·IP·디렉터리 경로는 일반화된 예시로 비식별화했다.

## 사전 준비: 메타데이터 수집과 OS 백업

RAID 구성 변경 전에는 단순히 데이터만 복사하는 것이 아니라, **디스크 레이아웃과 부팅 구조 전체를 스냅샷**으로 남겨 두어야 장애 시 복구 시간을 크게 줄일 수 있다.

### 1. 디스크·파티션·부트 정보 사전 백업

작업 전 현재 서버의 블록 디바이스, UUID, LVM, 마운트 구조를 텍스트 파일로 저장해 내부 백업 서버로 이관해 둔다.

```bash
mkdir -p /root/precheck_$(date +%Y%m%d)
cd /root/precheck_$(date +%Y%m%d)

lsblk -f > lsblk.txt
blkid > blkid.txt
fdisk -l > fdisk.txt
df -hT > df.txt
{ pvs; vgs; lvs; } > lvm.txt
cp /etc/fstab ./fstab.bak
efibootmgr -v > efibootmgr.txt
```

### 2. ReaR(Relax-and-Recover) 기반 온라인 OS 백업

ReaR는 실행 중인 리눅스 시스템의 부팅 가능한 복구 이미지(ISO)와 OS 파일시스템 백업을 함께 생성해 주는 도구다. 대용량 서비스 데이터 영역(`/data` 등)까지 포함하면 백업 시간이 길어지고 용량이 폭증하므로, OS 영역만 분리해 백업하는 것이 핵심이다.

`/etc/rear/local.conf` 설정 예시는 다음과 같다.

```bash
# /etc/rear/local.conf
OUTPUT=ISO
OUTPUT_URL=file:///backup/rear
BACKUP=NETFS
BACKUP_URL=file:///backup/rear

# 대용량 데이터 및 임시 경로 제외
BACKUP_PROG_EXCLUDE=("${BACKUP_PROG_EXCLUDE[@]}" '/data/*' '/tmp/*' '/var/tmp/*' '/backup/*')
```

설정을 마친 뒤 상세 로그(`-v`)를 켜고 백업을 수행한다.

```bash
sudo rear -v mkbackup
```

> [!WARNING]
> 폐쇄망 환경에서는 `rear` 패키지 자체뿐만 아니라 `genisoimage`(또는 `xorriso`), `syslinux`, `nfs-utils` 등 의존성 패키지가 로컬 레포지토리에 누락되어 ISO 생성 단계에서 실패하는 경우가 잦다. 반드시 작업 전 검증 서버에서 패키지 의존성과 ISO 빌드 성공 여부를 먼저 확인해야 한다.

### 3. 폐쇄망 대안: 표준 `tar` 기반 OS 백업

ReaR 의존성 확보가 어렵거나 일정상 즉시 백업이 필요할 때는, 리눅스 기본 도구인 `tar`로 OS 전체를 아카이빙하고 원격 백업 서버로 이관하는 방식을 병행할 수 있다. Rocky Linux 9처럼 SELinux가 활성화된 환경에서는 확장 속성(`--xattrs`, `--acls`, `--selinux`)을 반드시 유지해야 복원 후 권한 오류를 막을 수 있다.

```bash
sudo tar --xattrs --acls --selinux -cpzf /backup/os-backup-$(date +%Y%m%d).tar.gz \
  --exclude=/backup \
  --exclude=/proc \
  --exclude=/sys \
  --exclude=/dev \
  --exclude=/run \
  --exclude=/tmp \
  --exclude=/mnt \
  --exclude=/media \
  --exclude=/data \
  /

# 외부 백업 서버로 이관
scp /backup/os-backup-$(date +%Y%m%d).tar.gz backup-user@192.0.2.10:/storage/os-backups/
```

## 트러블슈팅 1: RAID 0 → RAID 1 온라인 전환과 컨트롤러 혼선

실제 서버에 신규 디스크를 증설한 뒤 RAID 0 볼륨을 RAID 1으로 전환하는 과정에서 두 가지 포인트를 주의해야 한다.

### 1. `storcli64`를 활용한 온라인 RAID 1 마이그레이션

Broadcom/MegaRAID 계열 컨트롤러 환경에서는 OS를 내리지 않고 `storcli64`로 온라인 마이그레이션(RLM, RAID Level Migration)을 수행할 수 있다.

먼저 컨트롤러, 가상 드라이브(VD), 물리 슬롯(Enclosure:Slot) 상태를 정확히 확인한다.

```bash
# 컨트롤러 및 가상 드라이브 현황 조회
storcli64 /c0 show
storcli64 /c0 /vall show

# 물리 디스크 상태 확인 (신규 디스크가 UGood 상태인지 검증)
storcli64 /c0 /eall /sall show
```

신규 디스크가 `UGood`(Unconfigured Good) 상태인 것을 확인했다면, 기존 RAID 0 가상 드라이브(`/v0`)에 해당 디스크(예: `252:1`)를 추가해 RAID 1으로 전환한다.

```bash
# RAID 0 -> RAID 1 온라인 마이그레이션 시작
storcli64 /c0 /v0 start migrate type=raid1 option=add drives=252:1

# 리빌드/마이그레이션 진행률 실시간 모니터링
storcli64 /c0 /v0 show migrate
```

> [!CAUTION]
> 마이그레이션이 진행 중일 때는 디스크 I/O 부하가 크게 증가하며, 완료(`Status: Done` / `State: Optl`) 전까지 강제 재부팅이나 전원 차단을 해서는 안 된다. 완료 후 반드시 `storcli64 /c0 /vall show`로 `TYPE`이 `RAID1`, `State`가 `Optl`로 변경되었는지 확인해야 한다.

### 2. OS 부트 전용 컨트롤러가 `storcli64`에 보이지 않는 문제

작업 도중 의외로 자주 겪는 함정이 있다. `storcli64 /c0 show`를 실행했는데 **데이터 디스크만 보이고 OS가 설치된 디스크(M.2 NVMe 등)가 목록에 전혀 나타나지 않는 현상**이다.

원인은 물리 서버 아키텍처에 있다. 최신 엔터프라이즈 서버(예: HPE ProLiant Gen11 계열)는 데이터용 RAID 컨트롤러와 별개로 **OS 부팅 전용 하드웨어 RAID 카드(예: NS204i-u)**를 별도 슬롯에 장착하는 경우가 많다. 이 장치는 OS에서 일반 NVMe 블록 디바이스처럼 보이며 `storcli64` 제어 대상이 아니다.

이럴 때는 서버 관리 인터페이스(BMC/iLO)와 통신하는 `ilorest` CLI를 사용해 하드웨어 레벨에서 부트 컨트롤러와 M.2 SSD 2개의 RAID 1 미러링 구성을 직접 검증할 수 있다.

```bash
# 로컬 iLO 세션 로그인
sudo ilorest login

# 스토리지 컨트롤러 및 논리 볼륨(RAID 1) 상태 조회
sudo ilorest select StorageController
sudo ilorest get

sudo ilorest select Volume
sudo ilorest get

# 세션 종료
sudo ilorest logout
```

> [!TIP]
> OS 레벨(`lsblk`)에서는 하드웨어 RAID 1 볼륨이 단일 디스크(`/dev/nvme0n1` 등)로만 보이기 때문에 "단일 디스크(Non-RAID)로 잘못 깔린 것 아닌가?"라는 오해가 생기기 쉽다. OS 레이어, RAID 컨트롤러(`storcli64`), BMC/iLO 레이어(`ilorest`) 세 계층을 분리해서 교차 검증하는 습관이 중요하다.

## 트러블슈팅 2: 부팅 장애 시 물리 콘솔 복구 절차

RAID 전환이나 디스크 교체, 커널 패치 이후 재부팅 시 `dracut` 프롬프트나 Emergency Shell로 떨어지는 경우가 발생할 수 있다. 대표적인 원인은 다음과 같다.

- 디스크/파티션 변경으로 인한 `/etc/fstab` 내 UUID 불일치
- 기존 `initramfs`에 변경된 스토리지 드라이버 또는 LVM 구조 미반영
- 파일시스템 복원 후 SELinux 컨텍스트 손상

원격 SSH가 불가능한 상태이므로 IDC 현장의 물리 콘솔(KVM) 또는 BMC 원격 콘솔(HTML5 Console)로 접속해 Rocky Linux 설치 ISO(Rescue 모드)로 부팅한다.

### 1. 볼륨 마운트 및 백업 복원

Rescue 셸에 진입한 뒤 LVM 볼륨을 활성화하고 루트 및 부트 파티션을 마운트한다.

```bash
# LVM 볼륨 스캔 및 활성화
vgscan
vgchange -ay
lsblk -f

# 대상 파티션 마운트 (디바이스명은 환경에 맞게 조정)
mkdir -p /mnt/restore
mount /dev/mapper/rl-root /mnt/restore
mount /dev/sda2 /mnt/restore/boot
mount /dev/sda1 /mnt/restore/boot/efi
```

ReaR ISO로 부팅했다면 `rear -v recover` 명령으로 레이아웃 생성부터 복원까지 자동 진행할 수 있다. 반면 `tar` 백업으로 수동 복원해야 한다면 마운트된 `/mnt/restore` 경로에 아카이브를 풀어준다.

```bash
# tar 백업 복원 (SELinux/ACL 속성 유지)
tar --xattrs --acls --selinux -xpzf /tmp/os-backup.tar.gz -C /mnt/restore

# 제외했던 가상 파일시스템 디렉터리 생성
mkdir -p /mnt/restore/{proc,sys,dev,run,tmp,mnt,media}
chmod 1777 /mnt/restore/tmp
```

### 2. `chroot` 진입 후 UUID·initramfs·GRUB 재구성

복원 직후 바로 재부팅하면 새 디스크의 UUID나 부트로더 정보가 어긋나 다시 부팅에 실패할 수 있다. 가상 파일시스템을 바인드 마운트하고 `chroot`로 진입해 마무리 작업을 수행한다.

```bash
for dir in /dev /proc /sys /run; do
  mount --bind "$dir" "/mnt/restore$dir"
done

chroot /mnt/restore /bin/bash
```

`chroot` 내부에서 현재 블록 디바이스의 UUID를 확인해 `/etc/fstab`을 맞춘 뒤, `initramfs`와 GRUB 설정을 재생성한다.

```bash
# 1. 현재 파티션 UUID 확인 및 /etc/fstab 대조·수정
blkid
vi /etc/fstab

# 2. initramfs 재생성
dracut --regenerate-all --force

# 3. GRUB 설정 재생성 (Rocky Linux 9 기준, UEFI 환경도 /boot/grub2/grub.cfg 사용)
grub2-mkconfig -o /boot/grub2/grub.cfg

# 4. 다음 부팅 시 SELinux 컨텍스트 전체 재라벨링 예약
touch /.autorelabel
```

> [!IMPORTANT]
> Rocky Linux 9(RHEL 9 계열)에서는 UEFI 환경이라 하더라도 `/boot/efi/EFI/rocky/grub.cfg`가 `/boot/grub2/grub.cfg`를 가리키는 스텁(Stub) 파일 역할을 한다. 과거 습관대로 EFI 경로의 파일을 직접 덮어쓰면 오히려 부팅 메뉴가 꼬일 수 있으므로 주의해야 한다.

모든 작업이 끝나면 `chroot`에서 나와 깔끔하게 언마운트한 뒤 재부팅한다.

```bash
exit
umount -R /mnt/restore
reboot
```

## 작업 후 점검 체크리스트 및 회고

재부팅 후 정상 로그인에 성공했다면 아래 항목을 순서대로 최종 점검한다.

```text
[ ] storcli64 /c0 /vall show -> RAID1 / State: Optl 확인
[ ] ilorest -> OS 부트 전용 컨트롤러(M.2) 미러링 정상 확인
[ ] lsblk -f / df -hT -> 모든 파일시스템 및 /data 마운트 정상 확인
[ ] systemctl --failed -> 실패한 시스템 데몬 유무 확인
[ ] sestatus / audit.log -> SELinux 재라벨링 이후 권한 거부(AVC) 여부 확인
```

이번 작업을 통해 얻은 가장 큰 교훈은 두 가지다.

첫째, **백업은 '파일을 만든 시점'이 아니라 '복구 절차가 검증된 시점'에 완료된다.** 폐쇄망에서는 ReaR처럼 편한 도구라도 패키지 의존성 하나 때문에 막힐 수 있으므로, `tar` + 메타데이터 스냅샷 + `chroot` 복구 절차를 언제든 꺼내 쓸 수 있는 플랜 B로 표준화해 두어야 한다.

둘째, **OS 화면에 보이는 정보만 믿지 말고 하드웨어 계층까지 내려가 확인해야 한다.** OS에서 단일 디스크로 보이던 장치가 실제로는 전용 부트 컨트롤러 아래 RAID 1로 보호되고 있었듯, 리눅스 시스템 엔지니어링에서는 OS 커널·스토리지 컨트롤러·BMC/iLO 계층을 통합적으로 바라보는 시야가 장애 대응 속도를 결정한다.