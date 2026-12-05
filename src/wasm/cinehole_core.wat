(module
  (memory (export "memory") 4)

  ;; Fast 32-bit FNV-1a byte hash in native WebAssembly
  (func (export "fnv1a32") (param $ptr i32) (param $len i32) (result i32)
    (local $hash i32)
    (local $i i32)
    (local $end i32)
    (local.set $hash (i32.const 0x811c9dc5))
    (local.set $i (local.get $ptr))
    (local.set $end (i32.add (local.get $ptr) (local.get $len)))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_u (local.get $i) (local.get $end)))
        (local.set $hash
          (i32.mul
            (i32.xor (local.get $hash) (i32.load8_u (local.get $i)))
            (i32.const 0x01000193)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)
      )
    )
    (local.get $hash)
  )

  ;; Counts valid 188-byte aligned MPEG-TS sync packets (0x47)
  (func (export "scanTsPackets") (param $ptr i32) (param $len i32) (result i32)
    (local $i i32)
    (local $end i32)
    (local $count i32)
    (local $syncStart i32)
    (local.set $i (local.get $ptr))
    (local.set $end (i32.add (local.get $ptr) (local.get $len)))
    (local.set $syncStart (i32.const -1))
    (block $found
      (loop $findSync
        (br_if $found (i32.ge_u (local.get $i) (local.get $end)))
        (if (i32.eq (i32.load8_u (local.get $i)) (i32.const 0x47))
          (then
            (if (i32.lt_u (i32.add (local.get $i) (i32.const 188)) (local.get $end))
              (then
                (if (i32.eq (i32.load8_u (i32.add (local.get $i) (i32.const 188))) (i32.const 0x47))
                  (then
                    (local.set $syncStart (local.get $i))
                    (br $found)
                  )
                )
              )
            )
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $findSync)
      )
    )
    (if (i32.eq (local.get $syncStart) (i32.const -1))
      (then (return (i32.const 0)))
    )
    (local.set $i (local.get $syncStart))
    (local.set $count (i32.const 0))
    (block $done
      (loop $stride
        (br_if $done (i32.ge_u (local.get $i) (local.get $end)))
        (if (i32.eq (i32.load8_u (local.get $i)) (i32.const 0x47))
          (then (local.set $count (i32.add (local.get $count) (i32.const 1))))
        )
        (local.set $i (i32.add (local.get $i) (i32.const 188)))
        (br $stride)
      )
    )
    (local.get $count)
  )

  ;; Helper: ASCII tolower
  (func $toLower (param $c i32) (result i32)
    (if (i32.and (i32.ge_u (local.get $c) (i32.const 65)) (i32.le_u (local.get $c) (i32.const 90)))
      (then (return (i32.add (local.get $c) (i32.const 32))))
    )
    (local.get $c)
  )

  ;; Zero-allocation fuzzy match scoring in WASM (0 .. 1000)
  (func (export "fuzzyScore")
    (param $qPtr i32) (param $qLen i32) (param $tPtr i32) (param $tLen i32) (result i32)
    (local $ti i32)
    (local $qi i32)
    (local $maxTi i32)
    (local $matched i32)
    (local $cq i32)
    (local $ct i32)
    (local $subHits i32)

    (if (i32.or (i32.eqz (local.get $qLen)) (i32.gt_u (local.get $qLen) (local.get $tLen)))
      (then (return (i32.const 0)))
    )

    ;; Check contiguous case-insensitive match at every position
    (local.set $ti (i32.const 0))
    (local.set $maxTi (i32.sub (local.get $tLen) (local.get $qLen)))
    (block $subDone
      (loop $outer
        (br_if $subDone (i32.gt_u (local.get $ti) (local.get $maxTi)))
        (local.set $matched (i32.const 1))
        (local.set $qi (i32.const 0))
        (block $innerDone
          (loop $inner
            (br_if $innerDone (i32.ge_u (local.get $qi) (local.get $qLen)))
            (local.set $cq (call $toLower (i32.load8_u (i32.add (local.get $qPtr) (local.get $qi)))))
            (local.set $ct (call $toLower (i32.load8_u (i32.add (local.get $tPtr) (i32.add (local.get $ti) (local.get $qi))))))
            (if (i32.ne (local.get $cq) (local.get $ct))
              (then
                (local.set $matched (i32.const 0))
                (br $innerDone)
              )
            )
            (local.set $qi (i32.add (local.get $qi) (i32.const 1)))
            (br $inner)
          )
        )
        (if (local.get $matched)
          (then
            (if (i32.eq (local.get $qLen) (local.get $tLen))
              (then (return (i32.const 1000)))
            )
            (if (i32.eqz (local.get $ti))
              (then (return (i32.const 850)))
            )
            (if (i32.eq (i32.load8_u (i32.add (local.get $tPtr) (i32.sub (local.get $ti) (i32.const 1)))) (i32.const 32))
              (then (return (i32.const 720)))
            )
            (return (i32.const 550))
          )
        )
        (local.set $ti (i32.add (local.get $ti) (i32.const 1)))
        (br $outer)
      )
    )

    ;; Ordered subsequence score fallback
    (local.set $qi (i32.const 0))
    (local.set $ti (i32.const 0))
    (local.set $subHits (i32.const 0))
    (block $seqDone
      (loop $seq
        (br_if $seqDone (i32.or (i32.ge_u (local.get $qi) (local.get $qLen)) (i32.ge_u (local.get $ti) (local.get $tLen))))
        (local.set $cq (call $toLower (i32.load8_u (i32.add (local.get $qPtr) (local.get $qi)))))
        (local.set $ct (call $toLower (i32.load8_u (i32.add (local.get $tPtr) (local.get $ti)))))
        (if (i32.eq (local.get $cq) (local.get $ct))
          (then
            (local.set $qi (i32.add (local.get $qi) (i32.const 1)))
            (local.set $subHits (i32.add (local.get $subHits) (i32.const 1)))
          )
        )
        (local.set $ti (i32.add (local.get $ti) (i32.const 1)))
        (br $seq)
      )
    )
    (if (i32.eq (local.get $qi) (local.get $qLen))
      (then (return (i32.add (i32.const 120) (i32.mul (local.get $subHits) (i32.const 12)))))
    )
    (i32.const 0)
  )

  ;; Fast integer stream ranking arithmetic
  (func (export "streamRankScore") (param $qualScore i32) (param $latencyMs i32) (param $formatBonus i32) (result i32)
    (i32.sub
      (i32.add
        (i32.mul (local.get $qualScore) (i32.const 100))
        (i32.mul (local.get $formatBonus) (i32.const 100)))
      (i32.mul (local.get $latencyMs) (i32.const 16)))
  )
)
