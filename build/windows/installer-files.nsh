; The two cuBLAS DLLs come from the exact NVIDIA archive pinned in fetch/cuda.json.
; All builds keep the custom 2CatPrice GPU engine, its tiny loader and the license.
!ifdef GPU_ONLINE
  SetCompressor lzma
  SetCompressorDictSize 32
!else
  SetCompressor zlib
!endif

!macro CopyProgram
  !ifdef GPU_ONLINE
    !ifdef COMPACT_SEED
      File /r /x cublas64_12.dll /x cublasLt64_12.dll /x catalog-seed.sqlite "${PROGRAM}/*"
    !else
      !ifdef UPDATE_PAYLOAD
      ; app.asar contains a large, already compressed voice pack. LZMA over
      ; changing JS + that pack makes every code edit invalidate all 55 MB.
      File /r /x cublas64_12.dll /x cublasLt64_12.dll /x app.asar "${PROGRAM}/*"
      SetOutPath "$Work\new\resources"
      SetCompress off
      File "${PROGRAM}/resources/app.asar"
      SetCompress auto
      SetOutPath "$Work\new"
      !else
      File /r /x cublas64_12.dll /x cublasLt64_12.dll "${PROGRAM}/*"
      !endif
    !endif
  !else
    File /r "${PROGRAM}/*"
  !endif
!macroend

!macro PrepareCUDA destination
  DetailPrint "正在校验 NVIDIA 显卡加速组件，缺少时自动下载（约 564 MB）……"
  nsExec::ExecToLog '"$PLUGINSDIR\model-fetch.exe" --cuda "${destination}" "$INSTDIR\resources\voice-win\cuda" "$INSTDIR\.2cat-downloads"'
  Pop $0
!macroend
