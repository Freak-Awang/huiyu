package com.im.server.service;

import com.im.common.entity.ImFile;
import com.im.server.mapper.FileMapper;
import com.im.server.service.storage.FileStorageClient;
import com.im.server.service.storage.FileStorageRouter;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.util.List;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

class FileRetentionServiceTest {
    @Test
    void retriesFailedObjectOnTheNextRunWithoutBlockingOtherObjects() throws Exception {
        var metadata = mock(FileMetadataService.class);
        var files = mock(FileMapper.class);
        var router = mock(FileStorageRouter.class);
        var storage = mock(FileStorageClient.class);
        var service = new FileRetentionService(metadata, files, router);
        ImFile first = file(11L), second = file(12L);
        when(files.selectList(any())).thenReturn(List.of(first, second)).thenReturn(List.of(first));
        when(router.clientFor("local", "local")).thenReturn(storage);
        doThrow(new IOException("temporarily unavailable")).doNothing().when(storage).delete("files/11");

        service.cleanupExpiredTemporaryFiles();
        verify(metadata, never()).markExpired(first);
        verify(metadata).markExpired(second);

        service.cleanupExpiredTemporaryFiles();
        verify(storage, times(2)).delete("files/11");
        verify(metadata).markExpired(first);
    }

    private static ImFile file(long id) {
        ImFile file = new ImFile();
        file.setId(id);
        file.setStorageType("local");
        file.setBucket("local");
        file.setObjectKey("files/" + id);
        return file;
    }
}
