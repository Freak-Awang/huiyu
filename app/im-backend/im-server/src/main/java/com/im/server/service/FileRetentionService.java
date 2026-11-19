package com.im.server.service;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.im.common.entity.ImFile;
import com.im.server.mapper.FileMapper;
import com.im.server.service.storage.FileStorageClient;
import com.im.server.service.storage.FileStorageRouter;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDateTime;
import java.util.List;

/**
 * 媒体保留策略服务：负责清理到期的中转文件和已替换的头像。
 */
@Service
public class FileRetentionService {

    private static final Logger log = LoggerFactory.getLogger(FileRetentionService.class);
    private static final int PAGE_SIZE = 200;
    private final FileMetadataService metadataService;
    private final FileMapper fileMapper;
    private final FileStorageRouter storageRouter;

    public FileRetentionService(
            FileMetadataService metadataService,
            FileMapper fileMapper,
            FileStorageRouter storageRouter) {
        this.metadataService = metadataService;
        this.fileMapper = fileMapper;
        this.storageRouter = storageRouter;
    }

    /**
     * 按主键分页清理本轮开始时已到期的文件。失败的对象留待下轮重试。
     */
    public void cleanupExpiredTemporaryFiles() {
        LocalDateTime cutoff = LocalDateTime.now();
        long lastId = 0;
        List<ImFile> batch;
        do {
            batch = fileMapper.selectList(new LambdaQueryWrapper<ImFile>()
                    .eq(ImFile::getTemporary, 1)
                    .eq(ImFile::getStatus, FileMetadataService.STATUS_AVAILABLE)
                    .le(ImFile::getExpiresAt, cutoff)
                    .gt(ImFile::getId, lastId)
                    .orderByAsc(ImFile::getId)
                    .last("LIMIT " + PAGE_SIZE));
            for (ImFile file : batch) {
                lastId = file.getId();
                try {
                    FileStorageClient storage = storageRouter.clientFor(file.getStorageType(), file.getBucket());
                    storage.delete(file.getObjectKey());
                    metadataService.markExpired(file);
                } catch (Exception e) {
                    log.warn("Failed to remove expired object for file {}", file.getId(), e);
                }
            }
        } while (batch.size() == PAGE_SIZE);
    }

    /**
     * 退役指定文件：标记过期并删除存储对象。
     * <p>
     * 使用 REQUIRES_NEW 传播级别，确保在调用方事务回滚时文件清理仍然生效。
     *
     * @param fileId 文件 ID
     */
    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void retireFile(Long fileId) {
        ImFile imFile = fileId != null ? fileMapper.selectById(fileId) : null;
        if (imFile == null || !FileMetadataService.STATUS_AVAILABLE.equals(imFile.getStatus())) {
            return;
        }
        // Make the previous avatar inaccessible immediately. The cleanup job also retries
        // this deletion if the object store is unavailable after the replacement commits.
        ImFile retired = new ImFile();
        retired.setId(fileId);
        retired.setTemporary(1);
        retired.setExpiresAt(LocalDateTime.now());
        fileMapper.updateById(retired);
        try {
            storageRouter.clientFor(imFile.getStorageType(), imFile.getBucket()).delete(imFile.getObjectKey());
        } catch (Exception e) {
            log.warn("Failed to remove retired avatar for file {}", fileId, e);
            return;
        }
        metadataService.markExpired(imFile);
    }
}
